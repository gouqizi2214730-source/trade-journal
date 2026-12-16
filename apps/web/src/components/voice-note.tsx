"use client";

import { useEffect, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Mic, MicOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { createDictationSession, dictationError, type SpeechRecognizer } from "@/lib/dictation";

/** Browser speech recognition requires microphone permission and sometimes a network service. */
export function VoiceNote({
  onText,
  onPrepare,
}: {
  onText: (text: string) => void;
  onPrepare: () => void;
}) {
  const [state, setState] = useState<"idle" | "starting" | "listening">("idle");
  const [error, setError] = useState("");
  const [keyboardHint, setKeyboardHint] = useState(false);
  const callback = useRef(onText);
  callback.current = onText;
  const session = useRef<ReturnType<typeof createDictationSession> | null>(null);
  useEffect(() => () => session.current?.dispose(), []);

  const showError = (message: string) => {
    setError(message);
  };
  const toggle = () => {
    if (state !== "idle") {
      session.current?.stop();
      return;
    }
    session.current?.dispose();
    setKeyboardHint(false);
    setError("");
    onPrepare();
    const speechWindow = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognizer;
      webkitSpeechRecognition?: new () => SpeechRecognizer;
    };
    const Constructor = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!Constructor) {
      showError("此浏览器不支持语音识别。请在 Chrome 中打开日志，或使用下方的键盘听写。");
      return;
    }
    try {
      session.current = createDictationSession(
        new Constructor(),
        {
          onText: (text) => callback.current(text),
          onState: setState,
          onError: showError,
        },
        navigator.language || "en-US",
      );
      session.current.start();
    } catch {
      showError(dictationError("start"));
    }
  };

  return (
    <Popover.Root
      open={Boolean(error)}
      onOpenChange={(open) => {
        if (!open) setError("");
      }}
    >
      <div className="relative shrink-0">
        <Popover.Anchor asChild>
          <Button
            type="button"
            variant={state === "idle" ? "outline" : "destructive"}
            size="sm"
            onClick={toggle}
            aria-pressed={state !== "idle"}
            title={state === "idle" ? "语音输入笔记" : "停止听写"}
          >
            {state === "idle" ? <Mic /> : <MicOff />}
            {state === "starting" ? "启动中…" : state === "listening" ? "正在聆听 · 停止" : "听写"}
          </Button>
        </Popover.Anchor>
        <Popover.Portal>
          <Popover.Content
            aria-label={"听写帮助"}
            align="end"
            sideOffset={8}
            collisionPadding={12}
            onCloseAutoFocus={(event) => {
              if (keyboardHint) {
                event.preventDefault();
                onPrepare();
              }
            }}
            className="journal-popup z-50 max-h-[var(--radix-popover-content-available-height)] w-80 max-w-[calc(100vw-24px)] space-y-3 overflow-y-auto rounded-xl border bg-card p-4 text-sm shadow-lg"
          >
            <p role="alert">{error}</p>
            <p className="text-muted-foreground">
              键盘听写会直接输入到笔记中。使用键盘上的麦克风键或系统的听写快捷键。Windows 可按 Win +
              H；Mac 请在 系统设置 → 键盘 中启用听写。
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  session.current?.dispose();
                  setError("");
                  setKeyboardHint(true);
                  onPrepare();
                }}
              >
                使用键盘听写
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setError("")}>
                关闭
              </Button>
            </div>
          </Popover.Content>
        </Popover.Portal>
        {keyboardHint && (
          <span role="status" className="sr-only">
            笔记已就绪。按键盘上的麦克风键或听写快捷键开始说话。
          </span>
        )}
      </div>
    </Popover.Root>
  );
}
