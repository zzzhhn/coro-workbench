export const frontendRuntimePath: string;
export function frontendIdentity(root: string, backendPort: number): {
  kind: string;
  workspaceId: string;
  codeHash: string;
  backendPort: number;
};
