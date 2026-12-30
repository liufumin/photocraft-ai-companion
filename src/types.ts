export type AgentId = 'codex' | 'antigravity';
export type DockMode = 'left' | 'right' | 'float';

export interface PhotoCraftLayer {
  id: number;
  name: string;
  kind: string;
  visible: boolean;
  opacity: number;
  blend: string;
  selected: boolean;
}

export interface PhotoCraftDocSummary {
  index: number;
  name: string;
  path: string | null;
  width: number;
  height: number;
  dirty: boolean;
}

export interface PhotoCraftActiveDoc {
  name: string;
  path: string | null;
  width: number;
  height: number;
  depth: number;
  mode: string;
  activeLayer: number | null;
  hasSelection: boolean;
  canUndo: boolean;
  canRedo: boolean;
  layers: PhotoCraftLayer[];
}

export interface PhotoCraftState {
  connected: boolean;
  error?: string;
  appVersion?: string;
  port?: number;
  pid?: number;
  documents: PhotoCraftDocSummary[];
  activeIndex: number | null;
  activeDoc: PhotoCraftActiveDoc | null;
}

export interface UsageWindow {
  kind: 'five_hour' | 'seven_day' | 'window';
  minutes: number | null;
  usedPercent: number;
  remainingPercent: number;
  resetsAt: number | null;
}

export interface AgentUsage {
  plan: string | null;
  account?: { email?: string; plan?: string };
  windows: UsageWindow[];
}

export interface ModelOption {
  id: string;
  name: string;
  description?: string;
}

export interface ReasoningOption {
  id: string;
  name: string;
}

export interface McpServerItem {
  name: string;
  transport: string;
  target: string;
}

export interface AgentInfo {
  id: AgentId;
  name: string;
  recommended?: boolean;
  installed: boolean;
  cliPath: string | null;
  version: string | null;
  signedIn: boolean;
  accountLabel: string;
  enabled: boolean;
  usage: AgentUsage | null;
  usageLoading?: boolean;
  models: ModelOption[];
  currentModelId: string | null;
  reasoningConfigId: string | null;
  reasoningOptions: ReasoningOption[];
  currentReasoning: string | null;
  userMcps: McpServerItem[];
  allowedExtraMcps: string[];
  error?: string | null;
}

export interface ChatAttachment {
  id: string;
  name: string;
  absPath: string;
  relPath: string;
  previewDataUrl?: string;
}

export interface ToolCallItem {
  toolCallId: string;
  title: string;
  kind?: string;
  status: string;
  rawInput?: unknown;
  rawOutput?: unknown;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  thinking?: string;
  attachments?: ChatAttachment[];
  toolCalls?: ToolCallItem[];
  agentId?: AgentId;
  model?: string;
  timestamp: number;
  error?: string;
  streaming?: boolean;
}

export interface ChatThread {
  docKey: string;
  title: string;
  docPath: string | null;
  updatedAt: number;
  messages: ChatMessage[];
}

export interface AppSettings {
  enabledAgents: Record<AgentId, boolean>;
  selectedAgent: AgentId;
  selectedModelByAgent: Partial<Record<AgentId, string>>;
  selectedReasoningByAgent: Partial<Record<AgentId, string>>;
  allowedExtraMcps: Record<AgentId, string[]>;
  dockMode: DockMode;
}

export interface StreamEvent {
  docKey: string;
  messageId: string;
  type: 'text_delta' | 'thought_delta' | 'tool_call' | 'tool_call_update' | 'done' | 'error';
  text?: string;
  toolCall?: ToolCallItem;
  error?: string;
}

export interface PcCompanionApi {
  getInitialData(): Promise<{
    pcState: PhotoCraftState;
    agents: Record<AgentId, AgentInfo>;
    settings: AppSettings;
    threads: Record<string, ChatThread>;
  }>;
  refreshPhotoCraft(): Promise<PhotoCraftState>;
  selectPhotoCraftDoc(index: number): Promise<PhotoCraftState>;
  undoPhotoCraft(): Promise<PhotoCraftState>;
  exportToDesktop(): Promise<{ ok: boolean; path?: string; error?: string }>;
  renderPreview(): Promise<{ ok: boolean; dataUrl?: string; error?: string }>;
  refreshAgents(opts?: { fresh?: boolean }): Promise<Record<AgentId, AgentInfo>>;
  probeAgentModels(agentId: AgentId): Promise<AgentInfo>;
  loginAgent(agentId: AgentId): Promise<{ ok: boolean }>;
  updateSettings(patch: Partial<AppSettings>): Promise<AppSettings>;
  setDockMode(mode: DockMode): Promise<DockMode>;
  stageAttachment(payload: { name: string; dataUrl?: string; filePath?: string }): Promise<ChatAttachment>;
  pickImageFile(): Promise<ChatAttachment | null>;
  sendMessage(payload: {
    docKey: string;
    docTitle: string;
    docPath: string | null;
    text: string;
    attachments: ChatAttachment[];
    agentId: AgentId;
    modelId: string | null;
    reasoning: string | null;
  }): Promise<{ ok: boolean; messageId?: string; error?: string }>;
  cancelGeneration(docKey: string): Promise<void>;
  clearThread(docKey: string): Promise<void>;
  onPhotoCraftState(cb: (state: PhotoCraftState) => void): () => void;
  onStreamEvent(cb: (ev: StreamEvent) => void): () => void;
  onAgentsUpdated(cb: (agents: Record<AgentId, AgentInfo>) => void): () => void;
}

declare global {
  interface Window {
    pcCompanion?: PcCompanionApi;
  }
}
