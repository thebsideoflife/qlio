/**
 * Join titles (FFmpeg container Lambda). The API creates the new asset with
 * status JOINING and its ordered `joinSources`, then invokes this with
 * { mode: "start" }. The joined master is written to raw/{assetId}.mp4, and
 * that upload starts the normal ingest (startIndexing → transcription and
 * TwelveLabs), exactly as if it had been uploaded.
 *
 *   start  – probe the sources. Same format: concatenate with stream copy,
 *            right here. Different formats: fan out one "piece" per ≤10 min.
 *   piece  – re-encode one piece to the shared target (H.264 + PCM in MKV).
 *            The piece that completes the set starts "finish".
 *   finish – concatenate the pieces (video copied, audio encoded once).
 *
 * Failures set status JOIN_FAILED with joinError; listAssetsStatus also
 * reports a JOINING title that stopped moving (a Lambda timeout) as failed.
 */
import { Handler } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { DeleteObjectsCommand, GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { spawn } from "child_process";
import { createReadStream, promises as fs } from "fs";
import path from "path";
import {
  canStreamCopy,
  concatList,
  copyConcatArgs,
  finishArgs,
  joinTarget,
  pieceArgs,
  parseProbe,
  planPieces,
  type JoinPiece,
  type JoinTarget,
  type ProbedSource,
} from "../services/join";

const docClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const s3 = new S3Client({});
const lambda = new LambdaClient({});

const TABLE_NAME = process.env.TABLE_NAME!;
const BUCKET = process.env.BUCKET_NAME!;
const SELF = process.env.AWS_LAMBDA_FUNCTION_NAME!;
const WORK = "/tmp/join";

type JoinEvent =
  | { mode: "start"; assetId: string }
  | { mode: "piece"; assetId: string; piece: JoinPiece }
  | { mode: "finish"; assetId: string };

interface JoinSource {
  assetId: string;
  key: string;
  title?: string;
}

export const handler: Handler<JoinEvent> = async (event) => {
  console.log("joinAssets", JSON.stringify(event));
  try {
    await fs.rm(WORK, { recursive: true, force: true });
    await fs.mkdir(WORK, { recursive: true });
    if (event.mode === "start") await start(event.assetId);
    else if (event.mode === "piece") await runPiece(event.assetId, event.piece);
    else if (event.mode === "finish") await finish(event.assetId);
  } catch (err) {
    console.error("Join failed:", err);
    await fail(event.assetId, err instanceof Error ? err.message : String(err));
  } finally {
    await fs.rm(WORK, { recursive: true, force: true }).catch(() => undefined);
  }
};

/* ---- Modes ------------------------------------------------------------ */

async function start(assetId: string) {
  const asset = await getAsset(assetId);
  const sources = (asset.joinSources ?? []) as JoinSource[];
  if (sources.length < 2) throw new Error("Nothing to join");
  const urls = await Promise.all(sources.map((s) => signedUrl(s.key)));
  const probes = await Promise.all(urls.map(probe));
  probes.forEach((p, i) => {
    if (!p.video) throw new Error(`"${sources[i].title ?? sources[i].key}" has no video track`);
    if (!(p.duration > 0)) throw new Error(`Could not read the length of "${sources[i].title ?? sources[i].key}"`);
  });
  const duration = probes.reduce((sum, p) => sum + p.duration, 0);

  if (canStreamCopy(probes)) {
    await update(assetId, "SET joinStage = :s, joinMode = :m, #d = :d", { ":s": "joining", ":m": "copy", ":d": duration }, { "#d": "duration" });
    const out = path.join(WORK, "joined.mp4");
    await writeFileList(urls);
    await ffmpeg(copyConcatArgs(path.join(WORK, "list.txt"), out));
    await deliver(assetId, out);
    return;
  }

  const target = joinTarget(probes);
  const pieces = planPieces(probes.map((p) => p.duration));
  await update(
    assetId,
    "SET joinStage = :s, joinMode = :m, joinTarget = :t, joinPieceCount = :n, joinHasAudio = :a, #d = :d REMOVE joinDone",
    {
      ":s": "normalizing",
      ":m": "normalize",
      ":t": target,
      ":n": pieces.length,
      ":a": probes.map((p) => p.audio !== null),
      ":d": duration,
    },
    { "#d": "duration" },
  );
  await Promise.all(
    pieces.map((piece) =>
      lambda.send(
        new InvokeCommand({
          FunctionName: SELF,
          InvocationType: "Event",
          Payload: Buffer.from(JSON.stringify({ mode: "piece", assetId, piece })),
        }),
      ),
    ),
  );
  console.log(`Fanned out ${pieces.length} pieces to ${target.width}x${target.height} @ ${target.fps}`);
}

async function runPiece(assetId: string, piece: JoinPiece) {
  const asset = await getAsset(assetId);
  if (asset.status !== "JOINING") return; // failed or finished meanwhile
  const source = (asset.joinSources as JoinSource[])[piece.source];
  const target = asset.joinTarget as JoinTarget;
  const hasAudio = (asset.joinHasAudio as boolean[])[piece.source];
  const url = await signedUrl(source.key);
  const out = path.join(WORK, "piece.mkv");
  await ffmpeg(pieceArgs(url, piece, target, hasAudio, out));
  await putFile(pieceKey(assetId, piece.index), out, "video/x-matroska");

  // Idempotent: a retried piece adds the same member again
  const res = await docClient.send(
    new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { assetId },
      UpdateExpression: "ADD joinDone :p SET updatedAt = :u",
      ExpressionAttributeValues: { ":p": new Set([String(piece.index)]), ":u": new Date().toISOString() },
      ReturnValues: "ALL_NEW",
    }),
  );
  const done = (res.Attributes?.joinDone as Set<string> | undefined)?.size ?? 0;
  const total = Number(res.Attributes?.joinPieceCount ?? 0);
  console.log(`Piece ${piece.index} done (${done}/${total})`);
  if (done < total) return;
  // Exactly one invocation moves on to finishing
  try {
    await docClient.send(
      new UpdateCommand({
        TableName: TABLE_NAME,
        Key: { assetId },
        UpdateExpression: "SET joinStage = :f",
        ConditionExpression: "joinStage = :n",
        ExpressionAttributeValues: { ":f": "finishing", ":n": "normalizing" },
      }),
    );
  } catch (err) {
    if ((err as { name?: string }).name === "ConditionalCheckFailedException") return;
    throw err;
  }
  await lambda.send(
    new InvokeCommand({
      FunctionName: SELF,
      InvocationType: "Event",
      Payload: Buffer.from(JSON.stringify({ mode: "finish", assetId })),
    }),
  );
}

async function finish(assetId: string) {
  const asset = await getAsset(assetId);
  if (asset.status !== "JOINING") return;
  const count = Number(asset.joinPieceCount ?? 0);
  const keys = Array.from({ length: count }, (_, i) => pieceKey(assetId, i));
  await writeFileList(await Promise.all(keys.map(signedUrl)));
  const out = path.join(WORK, "joined.mp4");
  await ffmpeg(finishArgs(path.join(WORK, "list.txt"), out));
  await deliver(assetId, out);
  await s3
    .send(new DeleteObjectsCommand({ Bucket: BUCKET, Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true } }))
    .catch((err) => console.warn("Could not delete join pieces:", err));
}

/* ---- Helpers ---------------------------------------------------------- */

/** Upload the joined master where uploads land; that starts normal ingest. */
async function deliver(assetId: string, file: string) {
  const joined = await probe(file);
  const key = `raw/${assetId}.mp4`;
  // startIndexing reads duration (to decide on splitting) before indexing
  await update(
    assetId,
    "SET #s = :s, joinStage = :j, #k = :k, contentType = :c, #f = :f, #d = :d REMOVE joinError",
    { ":s": "UPLOADING", ":j": "done", ":k": key, ":c": "video/mp4", ":f": "MP4", ":d": joined.duration },
    { "#s": "status", "#k": "key", "#f": "format", "#d": "duration" },
  );
  await putFile(key, file, "video/mp4");
  console.log(`Joined ${assetId}: ${joined.duration.toFixed(1)}s → ${key}`);
}

async function fail(assetId: string, message: string) {
  await update(assetId, "SET #s = :s, joinError = :e", { ":s": "JOIN_FAILED", ":e": message.slice(0, 500) }, { "#s": "status" }).catch(
    (err) => console.error("Could not record join failure:", err),
  );
}

function pieceKey(assetId: string, index: number) {
  return `joins/${assetId}/piece-${String(index).padStart(4, "0")}.mkv`;
}

async function getAsset(assetId: string) {
  const res = await docClient.send(new GetCommand({ TableName: TABLE_NAME, Key: { assetId } }));
  if (!res.Item) throw new Error("Joined title no longer exists");
  return res.Item as Record<string, unknown>;
}

async function update(
  assetId: string,
  expression: string,
  values: Record<string, unknown>,
  names?: Record<string, string>,
) {
  const [set, ...rest] = expression.split(" REMOVE ");
  await docClient.send(
    new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { assetId },
      UpdateExpression: `${set}, updatedAt = :updatedAt${rest.length ? ` REMOVE ${rest.join(" REMOVE ")}` : ""}`,
      ConditionExpression: "attribute_exists(assetId)",
      ExpressionAttributeValues: { ...values, ":updatedAt": new Date().toISOString() },
      ...(names ? { ExpressionAttributeNames: names } : {}),
    }),
  );
}

function signedUrl(key: string) {
  return getSignedUrl(s3, new GetObjectCommand({ Bucket: BUCKET, Key: key }), { expiresIn: 6 * 3600 });
}

async function writeFileList(urls: string[]) {
  await fs.writeFile(path.join(WORK, "list.txt"), concatList(urls));
}

async function putFile(key: string, file: string, contentType: string) {
  await new Upload({
    client: s3,
    params: { Bucket: BUCKET, Key: key, Body: createReadStream(file), ContentType: contentType },
    partSize: 64 * 1024 * 1024,
    queueSize: 4,
  }).done();
}

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => {
      stderr += d.toString();
      if (stderr.length > 20000) stderr = stderr.slice(-10000);
    });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve(stdout) : reject(new Error(`${cmd} exited ${code}: ${stderr.slice(-800)}`)),
    );
  });
}

async function probe(input: string): Promise<ProbedSource> {
  const out = await run("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", input]);
  return parseProbe(JSON.parse(out));
}

async function ffmpeg(args: string[]) {
  await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...args]);
}
