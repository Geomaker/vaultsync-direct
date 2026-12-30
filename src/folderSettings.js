function parseCloudFolder(value, mode = "app") {
  let folder = value.trim();
  if (!folder) return "";
  if (mode === "app" && folder.startsWith("disk:/")) return null;
  if (folder.startsWith("disk:/")) folder = folder.slice(6);
  else if (folder.startsWith("/")) folder = folder.slice(1);
  if (folder.endsWith("/")) folder = folder.slice(0, -1);
  if (!folder || /[\\:\x00-\x1f\x7f]/.test(folder) || folder.split("/").some((part) => !part.trim() || part === "." || part === "..")) return null;
  return folder;
}
function cloudRoot(mode, folder) {
  const parsed = parseCloudFolder(folder, mode);
  if (!parsed || parsed !== folder) throw new Error("Invalid cloud folder.");
  return (mode === "app" ? "app:/" : "disk:/") + parsed;
}

export { parseCloudFolder, cloudRoot };
