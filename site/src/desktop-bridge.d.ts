// Single source of truth for the Electron preload bridge exposed on
// window.orchestraDesktop. Previously declared twice (App.tsx with the
// companion methods, VoiceControlPanel.tsx with the voice methods) with
// conflicting shapes — tsc -b failed on the duplicate. Merged 2026-11-11.
export {};

declare global {
  interface Window {
    orchestraDesktop?: {
      showFloatingHead: () => void;
      openChat: () => void;
      openDashboard: () => void;
      beginCompanionDrag: (screenX: number, screenY: number) => void;
      moveCompanionDrag: (screenX: number, screenY: number) => void;
      endCompanionDrag: () => void;
      onCompanionState: (
        callback: (state: { expanded: boolean }) => void,
      ) => () => void;
      voiceCommand?: (c: string) => void;
      voiceWake?: (t: string) => void;
      onVoiceState?: (cb: (s: unknown) => void) => () => void;
      onVoiceResult?: (cb: (r: unknown) => void) => () => void;
    };
    SpeechRecognition?: new () => {
      start: () => void;
      stop: () => void;
      onresult?: (e: never) => void;
      onerror?: () => void;
      continuous?: boolean;
      interimResults?: boolean;
    };
    webkitSpeechRecognition?: Window["SpeechRecognition"];
  }
}
