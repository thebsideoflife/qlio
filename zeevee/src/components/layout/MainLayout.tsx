import { useEffect, useState } from "react";
import {
  LogOut,
  KeyRound,
  Gauge,
  BookMarked,
  Search,
  ChevronRight,
  Film,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ModeToggle } from "@/components/mode-toggle";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { CreateMenu } from "@/components/home/CreateMenu";
import type { AssetCategory } from "@/lib/assetCategory";
import { useDispatch, useSelector } from "react-redux";
import { updateProjectTitle } from "@/store/editorSlice";
import { saveProjectTitle } from "@/lib/projectTitleSave";
import type { RootState, AppDispatch } from "@/store/store";
import { UploadWizard } from "@/components/upload/UploadWizard";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { EditableTitle } from "@/components/ui/editable-title";
import { UndoRedoButtons } from "@/components/editor/UndoRedoButtons";
import { cn } from "@/lib/utils";

interface MainLayoutProps {
  children: React.ReactNode;
}

export function MainLayout({ children }: MainLayoutProps) {
  const location = useLocation();
  const navigate = useNavigate();
  // We need to get projectId from params if we are in editor, but MainLayout wraps routes.
  // Location pathname parsing is safest or using a context, but we can try useParams.
  // Note: useParams might be empty here because MainLayout is outside the Route with :projectId?
  // Let's rely on checking pathname.

  const dispatch = useDispatch<AppDispatch>();
  const { projectTitle, assetName } = useSelector(
    (state: RootState) => state.editor,
  );

  const isEditorPage = location.pathname.startsWith("/editor");
  const isExportPage = /\/export$/.test(location.pathname);
  const projectIdFromPath = isEditorPage
    ? location.pathname.split("/")[2]
    : null;

  const isDashboardPage = location.pathname === "/";

  const [isPasswordOpen, setIsPasswordOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadCategory, setUploadCategory] = useState<AssetCategory | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const openUploadWith = (category: AssetCategory | null) => {
    setUploadCategory(category);
    setUploadOpen(true);
  };
  const [newPassword, setNewPassword] = useState("");


  // Listen for custom event to open upload wizard from other components
  useEffect(() => {
    const handleOpenUpload = (e: Event) => {
      const category = (e as CustomEvent<{ category?: AssetCategory }>).detail?.category ?? null;
      setUploadCategory(category);
      setUploadOpen(true);
    };
    window.addEventListener("open-upload-wizard", handleOpenUpload);
    return () =>
      window.removeEventListener("open-upload-wizard", handleOpenUpload);
  }, []);

  const handleLogout = () => {
    localStorage.removeItem("api_password");
    navigate("/signin");
  };

  const handlePasswordChange = () => {
    if (newPassword) {
      localStorage.setItem("api_password", newPassword);
      setIsPasswordOpen(false);
      setNewPassword("");
      // Ideally show a toast here
    }
  };

  return (
    <div className="flex h-screen w-full flex-col bg-background text-foreground overflow-hidden">
      <header
        className={cn(
          "flex h-14 sm:h-16 items-center justify-between px-4 sm:px-8 gap-3 sm:gap-6",
          isDashboardPage ? "bg-background" : "border-b-2 border-border bg-card",
        )}
      >
        <Link
          to="/"
          aria-label="Qlio home"
          className="flex items-center shrink-0 hover:opacity-85 transition-opacity"
        >
          <img src="/brand/qlio-logo-gold-light.svg" alt="Qlio" className="h-12 sm:h-14 w-auto dark:hidden" />
          <img src="/brand/qlio-logo-gold-dark.svg" alt="Qlio" className="h-12 sm:h-14 w-auto hidden dark:block" />
        </Link>

        {/* Editor page info and actions in header */}
        {isEditorPage && (
          <>
            <div
              className={cn(
                "flex-1 flex items-center justify-center min-w-0",
                isExportPage && "hidden md:flex",
              )}
            >
              <div className="text-center flex flex-col items-center min-w-0 max-w-full">
                <div className="flex items-center gap-2 text-sm min-w-0 max-w-full">
                  <span
                    className="text-muted-foreground max-w-[120px] sm:max-w-[200px] truncate font-medium"
                    title={assetName}
                  >
                    {assetName}
                  </span>
                  <ChevronRight className="h-3 w-3 text-muted-foreground shrink-0" />

                  {projectIdFromPath && (
                    <EditableTitle
                      title={projectTitle || "Untitled"}
                      onSave={(newTitle) => {
                        const previous = projectTitle;
                        dispatch(updateProjectTitle(newTitle));
                        saveProjectTitle(projectIdFromPath, newTitle).catch(
                          (err) => {
                            console.error("Failed to rename project", err);
                            dispatch(updateProjectTitle(previous));
                          },
                        );
                      }}
                      className="font-bold underline decoration-dotted decoration-muted-foreground/50 underline-offset-4 hover:bg-muted/50 px-1 py-0 rounded truncate max-w-[140px] sm:max-w-none"
                      inputClassName="h-7 px-1.5 py-0 text-sm font-bold border-border focus-visible:ring-1"
                    />
                  )}
                </div>
              </div>
            </div>
            <div className="flex gap-3 shrink-0">
              {isExportPage && projectIdFromPath ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => navigate(`/editor/${projectIdFromPath}`)}
                >
                  Back to Editor
                </Button>
              ) : (
                projectIdFromPath && (
                  <>
                    <UndoRedoButtons />
                    <Button
                      size="sm"
                      onClick={() =>
                        navigate(`/editor/${projectIdFromPath}/export`)
                      }
                    >
                      <Film className="h-4 w-4 mr-2" />
                      Export Video
                    </Button>
                  </>
                )
              )}
            </div>
          </>
        )}

        {/* Home: search and Create, top right */}
        {isDashboardPage && (
          <div className="flex-1 flex items-center justify-end gap-3">
            <div className="relative w-56 hidden md:block">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
              <Input
                type="search"
                aria-label="Search titles and verticals"
                placeholder="Search"
                value={searchParams.get("q") ?? ""}
                onChange={(e) => {
                  const q = e.target.value;
                  setSearchParams(q ? { q } : {}, { replace: true });
                }}
                className="h-9 pl-9 rounded-full bg-muted/60 border-transparent focus-visible:border-border"
              />
            </div>
            <CreateMenu onUpload={() => openUploadWith(null)} />
          </div>
        )}

        <div className="flex items-center gap-4">
          <ModeToggle />

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Avatar className="h-9 w-9 cursor-pointer border-2 border-border hover:border-brand-500 transition-colors">
                <AvatarImage src="/placeholder-user.jpg" alt="User" />
                <AvatarFallback className="bg-muted font-bold">
                  U
                </AvatarFallback>
              </Avatar>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="bg-card border-border">
              <DropdownMenuLabel className="font-bold">
                My Account
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => navigate("/evals")}>
                <Gauge className="mr-2 h-4 w-4" />
                Pipeline evals
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => navigate("/runbooks")}>
                <BookMarked className="mr-2 h-4 w-4" />
                Runbooks
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setIsPasswordOpen(true)}>
                <KeyRound className="mr-2 h-4 w-4" />
                Edit API Password
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={handleLogout}
                className="text-red-500 focus:text-red-400"
              >
                <LogOut className="mr-2 h-4 w-4" />
                Log out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>
      <main className="flex-1 overflow-auto bg-background">{children}</main>

      <Dialog open={isPasswordOpen} onOpenChange={setIsPasswordOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit API Password</DialogTitle>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid grid-cols-4 items-center gap-4">
              <Label htmlFor="password" className="text-right">
                New Password
              </Label>
              <Input
                id="password"
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="col-span-3"
              />
            </div>
          </div>
          <DialogFooter>
            <Button onClick={handlePasswordChange}>Save changes</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <UploadWizard open={uploadOpen} onOpenChange={setUploadOpen} initialCategory={uploadCategory} />
    </div>
  );
}
