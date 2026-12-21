import "./inspiration-font-faces.css";

// The small face declarations are available at startup. Download the fonts only
// when a paper route opens, while its page code and styles are also loading.
export async function loadInspirationFonts() {
  if (!document.fonts) return;
  // Every locale can contain mixed Chinese and English notes.
  const faces = ['400 12px "Courier Prime"', '700 12px "Courier Prime"', '400 12px "ChillKai"'];
  await Promise.allSettled(faces.map((face) => document.fonts.load(face, "灵感 Spark Notes")));
}
