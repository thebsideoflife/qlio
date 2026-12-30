import {
  AbsoluteFill,
  OffthreadVideo,
  Sequence,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type {
  CaptionedVideoProps,
  CaptionLine,
  CaptionSettings,
  SegmentFraming,
} from "./types";
import { introFrames } from "./types";
import { DEFAULT_SEGMENT_FRAMING } from "./types";
import { AutoFramedVideo } from "./AutoFramedVideo";
import { SquareTopVideo } from "./SquareTopVideo";
import { CaptionDisplay } from "./CaptionDisplay";
import { segmentFrameBounds, clipFrameToSourceTime, rebaseFramingKeyframesToClip } from "./segmentFrameBounds";

interface SegmentVideoProps {
  videoUrl: string;
  startTime: number;
  endTime: number;
  captions: CaptionLine[];
  captionSettings: CaptionSettings;
  framing?: SegmentFraming;
  framingEnabled?: boolean;
  squareTop?: boolean;
  sourceAspect?: number;
}

function SegmentVideo({
  videoUrl,
  startTime,
  endTime,
  captions,
  captionSettings,
  framing,
  framingEnabled = false,
  squareTop = false,
  sourceAspect,
}: SegmentVideoProps) {
  const frame = useCurrentFrame();
  const { fps, height } = useVideoConfig();
  const { startFrame, endFrame } = segmentFrameBounds(startTime, endTime, fps);

  // Displayed source frame time — not startTime + frame/fps, which is ½-frame
  // off when startTime sits between source frames.
  const currentTime = clipFrameToSourceTime(frame, startTime, fps);
  const clipFraming = framing
    ? {
        ...framing,
        keyframes: rebaseFramingKeyframesToClip(
          framing.keyframes,
          startTime,
          startFrame,
          fps,
        ),
      }
    : framing;

  // Validate videoUrl
  if (!videoUrl || videoUrl.trim() === "") {
    console.error("SegmentVideo: videoUrl is empty", {
      videoUrl,
      startTime,
      endTime,
    });
    return (
      <AbsoluteFill
        style={{
          backgroundColor: "red",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "white",
        }}
      >
        Error: No video URL
      </AbsoluteFill>
    );
  }

  // Square-top mode wipes out all other framing — render the square-top layout
  // and ignore segment.framing entirely.
  if (squareTop) {
    return (
      <SquareTopVideo
        src={videoUrl}
        startTime={startTime}
        endTime={endTime}
        captions={captions}
        captionSettings={captionSettings}
        currentTime={currentTime}
        containerHeight={height}
        segmentStart={startTime}
      />
    );
  }

  // Use AutoFramedVideo when framing is enabled
  if (framingEnabled && clipFraming) {
    return (
      <AutoFramedVideo
        src={videoUrl}
        framing={clipFraming}
        startFrom={startFrame}
        endAt={endFrame}
        clipFrame={frame}
        sourceAspect={sourceAspect}
      >
        <CaptionDisplay
          captions={captions}
          settings={captionSettings}
          currentTime={currentTime}
          containerHeight={height}
          segmentStart={startTime}
        />
      </AutoFramedVideo>
    );
  }

  // Default: no framing applied
  return (
    <AbsoluteFill>
      <OffthreadVideo
        src={videoUrl}
        startFrom={startFrame}
        endAt={endFrame}
      />
      <CaptionDisplay
        captions={captions}
        settings={captionSettings}
        currentTime={currentTime}
        containerHeight={height}
        segmentStart={startTime}
      />
    </AbsoluteFill>
  );
}

export const CaptionedVideo: React.FC<CaptionedVideoProps> = ({
  videoUrl,
  segments,
  captions,
  captionSettings,
  globalFraming,
  sourceAspect,
  intro,
}) => {
  const frame = useCurrentFrame();
  const { fps, height } = useVideoConfig();

  const framingEnabled = globalFraming?.enabled ?? false;
  // Square-top portrait mode wipes out all other framing while on. Only honored
  // when framing is enabled (consistent with the framingEnabled gate below).
  const squareTop = framingEnabled && !!globalFraming?.squareTop;

  // Validate videoUrl
  if (!videoUrl || videoUrl.trim() === "") {
    console.error("CaptionedVideo: videoUrl is empty or undefined", {
      videoUrl,
      segments: segments?.length,
      captions: captions?.length,
    });
    return (
      <AbsoluteFill
        style={{
          backgroundColor: "black",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "white",
          fontSize: "2rem",
          padding: "2rem",
          textAlign: "center",
        }}
      >
        <div>
          <div style={{ marginBottom: "1rem" }}>⚠️ Error</div>
          <div style={{ fontSize: "1.5rem" }}>
            No video source provided (videoUrl is empty)
          </div>
        </div>
      </AbsoluteFill>
    );
  }

  // No segments = render full video
  if (segments.length === 0) {
    const currentTime = frame / fps;

    // Square-top mode: render the full video as a square at the top of the
    // portrait frame, ignoring framing entirely.
    if (squareTop) {
      return (
        <SquareTopVideo
          src={videoUrl}
          startTime={0}
          endTime={0}
          captions={captions}
          captionSettings={captionSettings}
          currentTime={currentTime}
          containerHeight={height}
        />
      );
    }

    // Apply framing if enabled (use default framing with global aspect ratio)
    if (framingEnabled && globalFraming) {
      const defaultFraming: SegmentFraming = {
        ...DEFAULT_SEGMENT_FRAMING,
        aspectRatio: globalFraming.aspectRatio,
      };
      return (
        <AutoFramedVideo
          src={videoUrl}
          framing={defaultFraming}
          clipFrame={frame}
          sourceAspect={sourceAspect}
        >
          <CaptionDisplay
            captions={captions}
            settings={captionSettings}
            currentTime={currentTime}
            containerHeight={height}
          />
        </AutoFramedVideo>
      );
    }

    return (
      <AbsoluteFill style={{ backgroundColor: "black" }}>
        <OffthreadVideo src={videoUrl} />
        <CaptionDisplay
          captions={captions}
          settings={captionSettings}
          currentTime={currentTime}
          containerHeight={height}
        />
      </AbsoluteFill>
    );
  }

  // The intro clip plays first; the part's sequences start after it.
  const leadFrames = introFrames(intro, fps);

  // Build sequences for each segment — duration is always endFrame - startFrame.
  const sequences = segments.reduce<
    Array<{
      segment: (typeof segments)[0];
      startFrame: number;
      duration: number;
    }>
  >((acc, segment) => {
    const startFrame =
      acc.length > 0
        ? acc[acc.length - 1].startFrame + acc[acc.length - 1].duration
        : leadFrames;
    const { durationInFrames } = segmentFrameBounds(
      segment.startTime,
      segment.endTime,
      fps,
    );
    acc.push({ segment, startFrame, duration: durationInFrames });
    return acc;
  }, []);

  return (
    <AbsoluteFill style={{ backgroundColor: "black" }}>
      {leadFrames > 0 && intro && (
        <Sequence key="intro" from={0} durationInFrames={leadFrames}>
          <AbsoluteFill style={{ backgroundColor: "black" }}>
            <OffthreadVideo
              src={intro.url}
              style={{ width: "100%", height: "100%", objectFit: "contain" }}
            />
          </AbsoluteFill>
        </Sequence>
      )}
      {sequences.map(({ segment, startFrame, duration }) => {
        // Use segment-specific framing, or default with global aspect ratio
        const segmentFraming: SegmentFraming = segment.framing || {
          ...DEFAULT_SEGMENT_FRAMING,
          aspectRatio: globalFraming?.aspectRatio ?? "9:16",
        };

        return (
          <Sequence
            key={segment.id}
            from={startFrame}
            durationInFrames={duration}
          >
            <SegmentVideo
              videoUrl={videoUrl}
              startTime={segment.startTime}
              endTime={segment.endTime}
              captions={captions}
              captionSettings={captionSettings}
              framing={segmentFraming}
              framingEnabled={framingEnabled}
              squareTop={squareTop}
              sourceAspect={sourceAspect}
            />
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
};
