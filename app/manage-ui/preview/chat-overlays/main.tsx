const scene = new URLSearchParams(location.search).get("scene");

if (import.meta.env.MODE !== "chat-overlays") {
  document.getElementById("root")!.textContent =
    "请运行 npm run preview:chat-overlays 打开独立预览。";
} else if (scene) {
  void import("./scene").then(({ renderScene }) => renderScene(scene));
} else {
  void import("./gallery");
}
