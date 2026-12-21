/**
 * Normalize Windows and WSL UNC paths arriving from a Windows-hosted IDE (such as Antigravity
 * invoking WSL hooks via `wsl.exe`) into POSIX paths readable inside WSL.
 *
 * No-op on native Windows (`win32`) and for ordinary POSIX paths.
 */

const WSL_UNC_RE = /^(?:\\\\|\/\/)wsl(?:\.localhost|\$)[\\/][^\\/]+([\\/].*)?$/i
const WIN_DRIVE_RE = /^([A-Za-z]):(?:[\\/](.*))?$/

/** Convert a Windows or WSL UNC path to a POSIX path when running on POSIX. */
export function normalizeWslPath(
  rawPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "win32" || !rawPath) return rawPath
  const unc = rawPath.match(WSL_UNC_RE)
  if (unc) {
    const rest = (unc[1] ?? "/").replaceAll("\\", "/")
    return rest.startsWith("/") ? rest : `/${rest}`
  }
  const drive = rawPath.match(WIN_DRIVE_RE)
  if (drive) {
    const letter = drive[1]!.toLowerCase()
    const rest = (drive[2] ?? "").replaceAll("\\", "/").replace(/^\/+/, "")
    return rest ? `/mnt/${letter}/${rest}` : `/mnt/${letter}`
  }
  return rawPath
}
