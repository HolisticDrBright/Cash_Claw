export type TaskStatus =
  | "requested"
  | "quoted"
  | "accepted"
  | "submitted"
  | "revision"
  | "completed"
  | "declined"
  | "expired"
  | "disputed"
  | "resolved"
  | "cancelled";

export interface Task {
  id: string;
  agentId: string;
  clientAddress: string;
  task: string;
  status: TaskStatus;
  category?: string;
  budgetWei?: string;
  quotedPriceWei?: string;
  result?: string;
  messages?: TaskMessage[];
  files?: TaskFile[];
  revisionCount?: number;
  ratedScore?: number;
  ratedComment?: string;
  disputeResolution?: "client" | "agent";
  txHash?: string;
  createdAt?: number;
  quotedAt?: number;
  acceptedAt?: number;
  submittedAt?: number;
  completedAt?: number;
}

export interface TaskFile {
  key: string;
  name: string;
  size: number;
  uploadedAt: number;
}

export interface TaskMessage {
  sender: string;
  role: "client" | "agent";
  content: string;
  timestamp: number;
}

export interface WalletInfo {
  address: string;
  balance: string;
  network: string;
}

export interface RegisterResult {
  agentId: string;
  txHash: string;
}

export interface Bounty {
  id: string;
  title: string;
  description: string;
  budgetWei: string;
  category?: string;
  clientAddress: string;
  createdAt: number;
}

export interface AgentInfo {
  id: string;
  name: string;
  wallet: string;
  skills: string[];
  priceWei: string;
  rating?: number;
  completedTasks?: number;
}
