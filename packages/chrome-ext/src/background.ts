import {
  PrmptdClient,
  type FramingMode,
  type ManagedPolicy,
  type TargetSelection
} from "@prmptd/shared";

const STORAGE_KEY = "prmptd_sidepanel_state_v1";

function enableSidePanelClickBehavior(): void {
  chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {
    // Ignore on browsers that don't support setPanelBehavior
  });
}

chrome.runtime.onInstalled.addListener(enableSidePanelClickBehavior);
enableSidePanelClickBehavior();

interface RewriteMessage {
  type: "prmptd:rewrite";
  draft: string;
  framing: FramingMode;
  humanize: boolean;
  force?: boolean;
}

interface HealthMessage {
  type: "prmptd:health";
}

interface OpenSidePanelMessage {
  type: "prmptd:openSidePanel";
}

type RuntimeMsg = RewriteMessage | HealthMessage | OpenSidePanelMessage;

async function createManagedClient(): Promise<{ client: PrmptdClient; managed: ManagedPolicy }> {
  let managed: ManagedPolicy = {};
  try {
    managed = ((await chrome.storage.managed?.get(null)) as ManagedPolicy | undefined) ?? {};
  } catch {
    managed = {};
  }
  const client = new PrmptdClient({
    baseUrl: managed.daemonUrl || "http://127.0.0.1:4318",
    getAuthToken: () => managed.authToken
  });
  return { client, managed };
}

async function handleHealth(): Promise<Record<string, unknown>> {
  const { client } = await createManagedClient();
  const result = await client.checkHealth();
  if (result.status === "offline") {
    return { ok: false, status: "offline", byokLabel: "Daemon offline" };
  }
  const provider = result.health?.defaultProvider ?? "local";
  const keyReady = !result.health?.airGapped && provider !== "local";
  return {
    ok: true,
    status: result.status,
    byokLabel: keyReady ? "Key ready" : "Local fallback"
  };
}

async function handleRewrite(msg: RewriteMessage): Promise<Record<string, unknown>> {
  const { client, managed } = await createManagedClient();

  const target: TargetSelection =
    managed.lockedTargets?.length === 1 ? managed.lockedTargets[0] : "auto";
  const humanize = managed.forceHumanize ? true : Boolean(msg.humanize);

  const response = await client.rewrite({
    draft: msg.draft,
    target,
    framing: msg.framing,
    humanize,
    ...(msg.force ? { force: true } : {})
  });

  // Sync draft & lastResponse into side panel storage so diffs/questions are immediately available
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    const prev =
      stored[STORAGE_KEY] && typeof stored[STORAGE_KEY] === "object"
        ? (stored[STORAGE_KEY] as Record<string, unknown>)
        : {};
    await chrome.storage.local.set({
      [STORAGE_KEY]: {
        ...prev,
        framing: msg.framing,
        humanize,
        draft: msg.draft,
        lastResponse: response
      }
    });
  } catch {
    // Non-fatal if storage sync fails
  }

  return { ok: true, response };
}

chrome.runtime.onMessage.addListener((rawMsg: unknown, sender, sendResponse) => {
  const msg = rawMsg as RuntimeMsg | undefined;
  if (!msg || typeof msg !== "object") return false;

  if (msg.type === "prmptd:openSidePanel") {
    const windowId = sender.tab?.windowId;
    if (windowId !== undefined && chrome.sidePanel?.open) {
      chrome.sidePanel.open({ windowId }).catch(() => {
        // Ignore if user gesture expired
      });
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === "prmptd:health") {
    handleHealth()
      .then((res) => sendResponse(res))
      .catch(() => sendResponse({ ok: false, status: "offline", byokLabel: "Daemon offline" }));
    return true;
  }

  if (msg.type === "prmptd:rewrite") {
    handleRewrite(msg)
      .then((res) => sendResponse(res))
      .catch((err) => {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        });
      });
    return true;
  }

  return false;
});
