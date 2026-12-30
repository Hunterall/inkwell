import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Clapperboard, Columns2, Download, FileText, Pencil, Plus, Sparkles, Wand2 } from "lucide-react";
import { addDoc, collection, doc, serverTimestamp, updateDoc } from "firebase/firestore";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { streamWrite } from "@/lib/ai/stream-client";
import { formatScreenplay, exportScreenplayPdf } from "@/lib/screenplay";
import { auth, db } from "@/integrations/firebase/client";
import { generateFrameImage } from "@/lib/frames.functions";
import { getAiSettings } from "@/lib/settings";
import {
  bibleToText,
  extractScriptScenes,
  formatShotCode,
  getShortFramingCode,
  getShortMovementCode,
  useBible,
  useChapters,
  useFrames,
  type Frame,
} from "./data";
import type { Story } from "@/routes/_authenticated/stories_.$id";

export function ScriptTab({
  story,
  update,
}: {
  story: Story;
  update: (p: Partial<Story>) => void;
}) {
  const qc = useQueryClient();
  const genImage = useServerFn(generateFrameImage);
  const { data: chapters = [] } = useChapters(story.id);
  const { data: bible = [] } = useBible(story.id);
  const { data: frames = [] } = useFrames(story.id);
  const [busy, setBusy] = useState(false);
  const [progressMsg, setProgressMsg] = useState<string | null>(null);
  const [selectedChapterId, setSelectedChapterId] = useState<string>("all");
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [workspaceMode, setWorkspaceMode] = useState<"editor" | "split">("editor");
  const [activeSceneIndex, setActiveSceneIndex] = useState<number>(1);
  const [selectionPopover, setSelectionPopover] = useState<{
    text: string;
    top: number;
    left: number;
  } | null>(null);
  const [creatingShot, setCreatingShot] = useState(false);
  const [drawingShot, setDrawingShot] = useState<Record<string, boolean>>({});
  const scriptPaneRef = useRef<HTMLDivElement | null>(null);

  // PDF Export dialog state
  const [pdfTitle, setPdfTitle] = useState(story.title || "Untitled Screenplay");
  const [pdfAuthor, setPdfAuthor] = useState(auth.currentUser?.displayName || "");
  const [pdfAddress, setPdfAddress] = useState("");
  const [pdfPhone, setPdfPhone] = useState("");
  const [pdfEmail, setPdfEmail] = useState(auth.currentUser?.email || "");

  const scenes = (story.script || "")
    .split("\n")
    .filter((l) => /^(INT\.|EXT\.|INT\/EXT|EXT\/INT|I\/E\.)/i.test(l.trim()));

  const parsedScenes = extractScriptScenes(story.script || "");
  const activeScene =
    parsedScenes.find((s) => s.index === activeSceneIndex) ||
    parsedScenes[0] || {
      index: 1,
      heading: "SCENE 1",
      shortTitle: "Scene 1",
      text: story.script || "",
    };

  const sceneShots = frames.filter((f) => {
    if (typeof f.scene_number === "number") return f.scene_number === activeScene.index;
    return (
      f.scene_title?.toLowerCase() === activeScene.shortTitle.toLowerCase() ||
      f.heading?.toLowerCase() === activeScene.heading.toLowerCase()
    );
  });

  const nextShotNumber =
    sceneShots.reduce((max, f) => Math.max(max, f.shot_number ?? 0), 0) + 1 ||
    sceneShots.length + 1;

  function handleScriptSelection() {
    const sel = window.getSelection();
    const text = sel?.toString().trim() || "";
    if (!text || text.length < 3 || !sel?.rangeCount || !scriptPaneRef.current) {
      setSelectionPopover(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    const containerRect = scriptPaneRef.current.getBoundingClientRect();
    setSelectionPopover({
      text,
      top: rect.bottom - containerRect.top + 8,
      left: Math.max(12, Math.min(rect.left - containerRect.left, containerRect.width - 210)),
    });
  }

  async function makeShotFromSelection(snippetText: string) {
    if (!snippetText.trim()) return;
    setCreatingShot(true);
    try {
      const uid = auth.currentUser?.uid || "";
      await addDoc(collection(db, "frames"), {
        userId: uid,
        storyId: story.id,
        position: frames.length,
        heading: activeScene.heading,
        scene_title: activeScene.shortTitle,
        scene_number: activeScene.index,
        shot_number: nextShotNumber,
        description: snippetText.trim(),
        script_snippet: snippetText.trim(),
        image_url: null,
        lighting: /NIGHT/i.test(activeScene.heading) ? "night" : "day",
        framing: "Medium Shot (MS)",
        movement: "Static",
        focal_length: "35mm",
        camera_angle: "Eye-Level",
        createdAt: serverTimestamp(),
      });
      qc.invalidateQueries({ queryKey: ["frames", story.id] });
      toast.success(`Created shot ${activeScene.index}.${nextShotNumber}!`);
      setSelectionPopover(null);
      window.getSelection()?.removeAllRanges();
    } catch (e) {
      toast.error((e as Error).message || "Failed to create shot");
    } finally {
      setCreatingShot(false);
    }
  }

  async function drawShotSketch(f: Frame) {
    setDrawingShot((p) => ({ ...p, [f.id]: true }));
    try {
      const aiSettings = getAiSettings();
      const res = await genImage({
        data: {
          frameId: f.id,
          heading: f.heading,
          description: f.description,
          style: `${story.genre} ${story.style}`.trim(),
          provider: aiSettings.imageProvider,
          sketchMode: true,
          ...(f.framing ? { framing: f.framing } : {}),
          ...(f.movement ? { movement: f.movement } : {}),
          ...(f.focal_length ? { focalLength: f.focal_length } : {}),
          ...(aiSettings.imagePollinationsApiKey ? { pollinationsApiKey: aiSettings.imagePollinationsApiKey } : {}),
          ...(aiSettings.imagePollinationsModel ? { pollinationsModel: aiSettings.imagePollinationsModel } : {}),
          ...(aiSettings.imageCloudflareAccountId ? { cloudflareAccountId: aiSettings.imageCloudflareAccountId } : {}),
          ...(aiSettings.imageCloudflareApiToken ? { cloudflareApiToken: aiSettings.imageCloudflareApiToken } : {}),
          ...(aiSettings.imageCloudflareModel ? { cloudflareModel: aiSettings.imageCloudflareModel } : {}),
        },
      });
      if (res?.image_url) {
        await updateDoc(doc(db, "frames", f.id), { image_url: res.image_url });
        qc.invalidateQueries({ queryKey: ["frames", story.id] });
      }
    } catch (e) {
      toast.error((e as Error).message || "Failed to draw frame");
    } finally {
      setDrawingShot((p) => ({ ...p, [f.id]: false }));
    }
  }

  function renderHighlightedScript(text: string) {
    const snippets = sceneShots
      .map((s) => s.script_snippet?.trim())
      .filter((s): s is string => Boolean(s && s.length >= 3));
    if (!snippets.length) return text;

    const escaped = snippets.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const re = new RegExp(`(${escaped.join("|")})`, "g");
    const parts = text.split(re);
    return parts.map((part, idx) =>
      snippets.some((s) => s === part) ? (
        <mark
          key={idx}
          className="bg-amber-200/50 dark:bg-amber-500/25 text-inherit rounded px-0.5 border-b border-sepia/50"
        >
          {part}
        </mark>
      ) : (
        <span key={idx}>{part}</span>
      ),
    );
  }

  async function convertSingle(textToConvert: string, bibleText: string): Promise<string> {
    let result = "";
    await streamWrite(
      { mode: "script", text: textToConvert, bible: bibleText },
      (chunk) => {
        result = chunk;
      },
    );
    return formatScreenplay(result);
  }

  async function convert() {
    const validChapters = chapters.filter((c) => c.content?.trim());
    if (validChapters.length === 0) {
      toast.error("Write some chapters first.");
      return;
    }

    setBusy(true);
    const bibleText = bibleToText(bible);

    try {
      if (selectedChapterId === "all") {
        if (validChapters.length === 1) {
          const firstChap = validChapters[0]!;
          setProgressMsg("Adapting chapter to screenplay…");
          let rawResult = "";
          await streamWrite(
            { mode: "script", text: `${firstChap.title}\n\n${firstChap.content}`, bible: bibleText },
            (s) => {
              rawResult = s;
              update({ script: s });
            },
          );
          if (rawResult) {
            update({ script: formatScreenplay(rawResult) });
          }
        } else {
          let fullScript = "";
          for (let i = 0; i < validChapters.length; i++) {
            const chap = validChapters[i]!;
            setProgressMsg(
              `Adapting Chapter ${i + 1} of ${validChapters.length}: "${chap.title || `Chapter ${i + 1}`}"…`,
            );

            const chapText = `CHAPTER ${i + 1}: ${chap.title}\n\n${chap.content}`;
            const chapScript = await convertSingle(chapText, bibleText);

            if (chapScript.trim()) {
              if (fullScript) {
                fullScript +=
                  `\n\n/* ---------------------------------------- */\n/* CHAPTER ${i + 1}: ${chap.title} */\n/* ---------------------------------------- */\n\n` +
                  chapScript.trim();
              } else {
                fullScript = chapScript.trim();
              }
              update({ script: fullScript });
            }
          }
        }
        toast.success("Complete story converted to formatted screenplay!");
      } else {
        const chap = validChapters.find((c) => c.id === selectedChapterId);
        if (!chap) {
          toast.error("Selected chapter not found.");
          return;
        }
        setProgressMsg(`Adapting "${chap.title || "Chapter"}"…`);
        const chapText = `${chap.title}\n\n${chap.content}`;
        const newScript = await convertSingle(chapText, bibleText);

        if (newScript.trim()) {
          const combined = story.script.trim()
            ? `${story.script.trim()}\n\n/* ---------------------------------------- */\n/* ${chap.title} */\n/* ---------------------------------------- */\n\n${newScript.trim()}`
            : newScript.trim();
          update({ script: combined });
          toast.success(`Adapted and appended "${chap.title}" to screenplay!`);
        }
      }
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
      setProgressMsg(null);
    }
  }

  function handleAutoFormat() {
    if (!story.script?.trim()) {
      toast.error("No script content to format.");
      return;
    }
    const formatted = formatScreenplay(story.script);
    update({ script: formatted });
    toast.success("Screenplay formatted to standard theatrical Courier layout!");
  }

  function handleExportPdf() {
    if (!story.script?.trim()) {
      toast.error("Screenplay is empty. Write or generate one first.");
      return;
    }
    try {
      exportScreenplayPdf({
        title: pdfTitle || story.title || "Untitled Screenplay",
        author: pdfAuthor || "Screenwriter",
        script: story.script,
        contact: {
          address: pdfAddress.trim() || undefined,
          phone: pdfPhone.trim() || undefined,
          email: pdfEmail.trim() || undefined,
        },
      });
      setExportModalOpen(false);
      toast.success("Screenplay PDF downloaded successfully!");
    } catch (err) {
      toast.error("Failed to generate PDF: " + (err as Error).message);
    }
  }

  function downloadFountain() {
    const blob = new Blob([story.script], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${story.title || "script"}.fountain`;
    a.click();
  }

  return (
    <div className="space-y-4">
      {/* Mode Switcher Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-md border bg-background p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setWorkspaceMode("editor")}
            className={`px-3 py-1.5 rounded-sm flex items-center gap-1.5 transition-colors ${
              workspaceMode === "editor"
                ? "bg-muted text-foreground font-medium"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <FileText className="h-3.5 w-3.5" /> Script Editor
          </button>
          <button
            type="button"
            onClick={() => setWorkspaceMode("split")}
            className={`px-3 py-1.5 rounded-sm flex items-center gap-1.5 transition-colors ${
              workspaceMode === "split"
                ? "bg-sepia text-white font-medium"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Columns2 className="h-3.5 w-3.5" /> Split: Script & Shots
          </button>
        </div>

        {workspaceMode === "split" && parsedScenes.length > 0 && (
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">Scene:</span>
            <select
              value={activeScene.index}
              onChange={(e) => {
                setActiveSceneIndex(Number(e.target.value));
                setSelectionPopover(null);
              }}
              className="text-xs bg-background border border-border rounded-md px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-ring"
            >
              {parsedScenes.map((s) => (
                <option key={s.index} value={s.index}>
                  Sc {s.index} — {s.shortTitle}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {workspaceMode === "split" ? (
        <div className="grid gap-6 lg:grid-cols-[380px_1fr]">
          {/* Left Pane: Scene Shot List */}
          <div className="rounded-lg border bg-card p-4 space-y-3 h-fit lg:sticky lg:top-20">
            <div className="flex items-center justify-between border-b pb-2.5">
              <div>
                <h3 className="font-display text-sm font-semibold">
                  Sc {activeScene.index} — {activeScene.shortTitle}
                </h3>
                <p className="text-[11px] text-muted-foreground">
                  {sceneShots.length} shot{sceneShots.length === 1 ? "" : "s"}
                  {sceneShots.length > 0 &&
                    ` · ${sceneShots.filter((s) => !s.image_url).length} without a frame`}
                </p>
              </div>
              {sceneShots.some((s) => !s.image_url) && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    Promise.allSettled(
                      sceneShots.filter((s) => !s.image_url).map((s) => drawShotSketch(s)),
                    )
                  }
                  className="h-7 text-[11px] gap-1 border-sepia/30"
                >
                  <Pencil className="h-3 w-3 text-sepia" />
                  Draw {sceneShots.filter((s) => !s.image_url).length}
                </Button>
              )}
            </div>

            {sceneShots.length === 0 ? (
              <p className="text-xs text-muted-foreground py-4 text-center">
                Highlight any action line in the script on the right and click{" "}
                <strong>+ Make a shot</strong> to build this scene’s shot list.
              </p>
            ) : (
              <div className="space-y-2.5 max-h-[65vh] overflow-y-auto pr-1">
                {sceneShots.map((f, idx) => {
                  const code = formatShotCode(f, idx);
                  const meta = [
                    getShortFramingCode(f.framing),
                    getShortMovementCode(f.movement),
                    f.focal_length,
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <div
                      key={f.id}
                      className="rounded-md border bg-background p-2.5 space-y-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-sepia">
                          {code} <span className="text-muted-foreground font-normal">· {meta}</span>
                        </span>
                        {!f.image_url && (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={drawingShot[f.id]}
                            onClick={() => drawShotSketch(f)}
                            className="h-6 px-2 text-[11px]"
                          >
                            {drawingShot[f.id] ? "Waiting…" : "Generate"}
                          </Button>
                        )}
                      </div>
                      {f.image_url && (
                        <img
                          src={f.image_url}
                          alt={f.description}
                          className="w-full aspect-[16/9] object-cover rounded border"
                        />
                      )}
                      <p className="font-serif text-xs text-foreground/90">{f.description}</p>
                    </div>
                  );
                })}
              </div>
            )}

            <Button
              size="sm"
              variant="outline"
              className="w-full border-dashed text-xs gap-1.5"
              onClick={() => makeShotFromSelection(`Shot ${activeScene.index}.${nextShotNumber} in ${activeScene.shortTitle}`)}
              disabled={creatingShot}
            >
              <Plus className="h-3.5 w-3.5" /> Add shot
            </Button>
          </div>

          {/* Right Pane: Interactive Screenplay with + Make a shot Popover */}
          <div
            ref={scriptPaneRef}
            onMouseUp={handleScriptSelection}
            className="page relative rounded-md p-8 min-h-[70vh]"
          >
            <p className="text-[11px] font-sans text-muted-foreground mb-4 flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 text-sepia" />
              Highlight any action line below to turn it into a shot.
            </p>
            <div className="screenplay whitespace-pre-wrap leading-relaxed select-text">
              {activeScene.text ? renderHighlightedScript(activeScene.text) : "Your screenplay will appear here."}
            </div>

            {selectionPopover && (
              <div
                style={{ top: selectionPopover.top, left: selectionPopover.left }}
                className="absolute z-30 flex items-center gap-2 rounded-lg bg-zinc-900 text-white px-3 py-1.5 shadow-lg border border-zinc-700"
              >
                <button
                  type="button"
                  disabled={creatingShot}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => makeShotFromSelection(selectionPopover.text)}
                  className="flex items-center gap-1.5 text-xs font-medium hover:text-amber-300 transition-colors"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {creatingShot ? "Adding…" : "Make a shot"}
                </button>
                <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[11px] text-zinc-300">
                  {activeScene.index}.{nextShotNumber}
                </span>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[1fr_300px]">
          <div className="page rounded-md p-8">
            <Textarea
              value={story.script}
              onChange={(e) => update({ script: e.target.value })}
              placeholder="Your screenplay will appear here."
              className="screenplay min-h-[70vh] resize-none border-none bg-transparent p-0 shadow-none focus-visible:ring-0 leading-relaxed"
            />
          </div>

      <aside className="space-y-4">
        <div className="rounded-lg border border-sepia/20 bg-card p-4 space-y-3">
          <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground block">
            Scope
          </label>
          <select
            value={selectedChapterId}
            onChange={(e) => setSelectedChapterId(e.target.value)}
            disabled={busy}
            className="w-full text-xs bg-background border border-border rounded-md px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-ring"
          >
            <option value="all">Entire Story (All {chapters.length} Chapters Sequential)</option>
            {chapters.map((c, i) => (
              <option key={c.id} value={c.id}>
                Chapter {i + 1}: {c.title || `Untitled`}
              </option>
            ))}
          </select>

          <Button className="w-full" disabled={busy} onClick={convert}>
            <Clapperboard className="mr-2 h-4 w-4" />
            {busy
              ? "Adapting Screenplay…"
              : selectedChapterId === "all"
                ? "Convert Whole Story"
                : "Adapt & Append Chapter"}
          </Button>

          {progressMsg && (
            <p className="text-xs text-amber-500 font-mono animate-pulse text-center">
              {progressMsg}
            </p>
          )}
        </div>

        {/* Formatting & Export Actions */}
        <div className="rounded-lg border border-border bg-card p-4 space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Tools & Export
          </p>

          <Button
            variant="outline"
            className="w-full justify-start text-xs"
            disabled={!story.script?.trim() || busy}
            onClick={handleAutoFormat}
          >
            <Wand2 className="mr-2 h-3.5 w-3.5 text-sepia" />
            Format Screenplay (Courier Layout)
          </Button>

          <Button
            variant="outline"
            className="w-full justify-start text-xs border-sepia/30 hover:bg-sepia/10"
            disabled={!story.script?.trim()}
            onClick={() => {
              setPdfTitle(story.title || "Untitled Screenplay");
              setPdfAuthor(auth.currentUser?.displayName || "");
              setPdfEmail(auth.currentUser?.email || "");
              setExportModalOpen(true);
            }}
          >
            <FileText className="mr-2 h-3.5 w-3.5 text-sepia" />
            Export Screenplay (PDF)
          </Button>

          <Button
            variant="ghost"
            className="w-full justify-start text-xs text-muted-foreground"
            disabled={!story.script}
            onClick={downloadFountain}
          >
            <Download className="mr-2 h-3.5 w-3.5" />
            Download Fountain (.fountain)
          </Button>
        </div>

        <div>
          <div className="mb-2 flex items-center justify-between">
            <p className="font-mono text-xs uppercase tracking-widest text-sepia">
              Scene breakdown ({scenes.length})
            </p>
          </div>
          {scenes.length > 0 && (
            <p className="mb-2 text-[11px] text-muted-foreground leading-relaxed">
              💡 <em>Tip: Scout real-world filming destinations (e.g. Goa, Gokarna, Udupi for beaches; Manali for mountains) in <strong>Story Bible &rarr; Places</strong> or <strong>Storyboard</strong>.</em>
            </p>
          )}
          <ol className="space-y-1 font-mono text-xs max-h-60 overflow-y-auto pr-1">
            {scenes.map((s, i) => (
              <li key={i} className="line-clamp-1 hover:text-sepia transition-colors">
                {i + 1}. {s.trim()}
              </li>
            ))}
          </ol>
        </div>
      </aside>
        </div>
      )}

      {/* Screenplay PDF Export Dialog */}
      <Dialog open={exportModalOpen} onOpenChange={setExportModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FileText className="h-5 w-5 text-sepia" />
              Export Theatrical Screenplay PDF
            </DialogTitle>
            <DialogDescription>
              Exports your script to industry-standard theatrical screenplay format with Courier 12pt,
              exact margins, cover page, and scene numbering.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2 text-sm">
            <div className="space-y-1">
              <Label htmlFor="pdf-title" className="text-xs font-medium">
                Screenplay Title
              </Label>
              <Input
                id="pdf-title"
                value={pdfTitle}
                onChange={(e) => setPdfTitle(e.target.value)}
                placeholder="The Blind Date"
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="pdf-author" className="text-xs font-medium">
                Written By (Author Name)
              </Label>
              <Input
                id="pdf-author"
                value={pdfAuthor}
                onChange={(e) => setPdfAuthor(e.target.value)}
                placeholder="Author Name"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label htmlFor="pdf-email" className="text-xs font-medium">
                  Contact E-mail
                </Label>
                <Input
                  id="pdf-email"
                  value={pdfEmail}
                  onChange={(e) => setPdfEmail(e.target.value)}
                  placeholder="name@example.com"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="pdf-phone" className="text-xs font-medium">
                  Phone (Optional)
                </Label>
                <Input
                  id="pdf-phone"
                  value={pdfPhone}
                  onChange={(e) => setPdfPhone(e.target.value)}
                  placeholder="+1 (555) 0123"
                />
              </div>
            </div>

            <div className="space-y-1">
              <Label htmlFor="pdf-address" className="text-xs font-medium">
                Address / Agency (Optional)
              </Label>
              <Input
                id="pdf-address"
                value={pdfAddress}
                onChange={(e) => setPdfAddress(e.target.value)}
                placeholder="City, State"
              />
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setExportModalOpen(false)}>
              Cancel
            </Button>
            <Button onClick={handleExportPdf}>
              <Download className="mr-2 h-4 w-4" />
              Download PDF
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
