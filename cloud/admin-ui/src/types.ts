export interface DataRow {
  id?: string | number;
  profile?: DataRow;
  admin?: DataRow;
  files?: { exe?: DataRow; blockmap?: DataRow; [key: string]: unknown };
  [key: string]: unknown;
}
export interface Page<T = DataRow> {
  items: T[];
  total: number;
}
export interface Session {
  admin: { id: string; username: string };
  csrfToken: string;
}
export interface Column {
  key: string;
  label: string;
  width?: number;
  minWidth?: number;
  kind?: "date" | "status" | "number";
  sortable?: boolean;
}
export interface UserDetail {
  account: DataRow & { id: string; status?: string; username?: string };
  profile: DataRow & {
    displayName?: string;
    avatarUrl?: string;
    phone?: string;
    email?: string;
    timezone?: string;
  };
  identity: DataRow;
  space: DataRow;
  stats: DataRow;
  wechat: DataRow | null;
  devices: DataRow[];
  agents: DataRow[];
  sessions?: DataRow[];
}
export interface Operation extends DataRow {
  id: string;
  status?: string;
  type?: string;
  progress?: number;
  createdAt?: string;
  updatedAt?: string;
}
export interface MutationResult extends DataRow {
  operationId?: string;
  operation?: Operation;
}
