import { hello } from "@lyriclens/core";

export function App() {
  return (
    <main className="app">
      <h1>LyricLens</h1>
      <p data-testid="hello">{hello()}</p>
    </main>
  );
}
