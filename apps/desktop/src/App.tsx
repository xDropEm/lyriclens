import { cleanTitle } from "@lyriclens/core";

// Placeholder until the extension feeds real playback: shows that @lyriclens/core is linked.
const SAMPLE_TITLE = "Kesariya - Brahmastra | Ranbir Kapoor | Alia Bhatt | Pritam | Arijit Singh";
const SAMPLE_CHANNEL = "Sony Music India";

export function App() {
  const cleaned = cleanTitle(SAMPLE_TITLE, SAMPLE_CHANNEL);
  return (
    <main className="app">
      <h1>LyricLens</h1>
      <p className="muted">{SAMPLE_TITLE}</p>
      <p data-testid="cleaned">
        {cleaned.title}
        {cleaned.album ? ` · ${cleaned.album}` : ""} ({cleaned.confidence} confidence)
      </p>
    </main>
  );
}
