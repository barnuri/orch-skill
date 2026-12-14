import { accessSync, constants, existsSync } from "node:fs";
import { join } from "node:path";

/** The well-known SID of LocalSystem, the account the Windows orch service runs as. */
const SYSTEM_SID = "*S-1-5-18";

/**
 * The Windows orch service runs as LocalSystem, but minikube keeps its SSH key in the profile of the user who started the cluster,
 * and only that user may read it. Without the key `minikube image load` and `minikube status` fail with "Access is denied".
 * This class finds that case before the update starts and names the one command that fixes it.
 */
export class WindowsMinikubeKey {
  constructor(
    private readonly home: string,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly readable: (path: string) => boolean = canRead,
    private readonly profile = "minikube",
  ) {}

  get path(): string {
    return join(this.home, ".minikube", "machines", this.profile, "id_rsa");
  }

  /** The command to run once as the user that owns the cluster. */
  fix(): string {
    return `icacls "${this.path}" /grant "${SYSTEM_SID}:(R)"`;
  }

  /** The reason the update cannot run, or null. Only Windows has the problem, and only when the key exists but cannot be read. */
  problem(): string | null {
    if (this.platform !== "win32" || !existsSync(this.path) || this.readable(this.path)) return null;
    return `This orch runs as a service account that cannot read the minikube key ${this.path} (Access is denied). Run once as the user that owns the cluster: ${this.fix()}`;
  }
}

function canRead(path: string): boolean {
  try {
    accessSync(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}
