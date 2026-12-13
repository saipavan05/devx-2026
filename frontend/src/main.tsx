import { Component, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/barlow/400.css";
import "@fontsource/barlow/500.css";
import "@fontsource/barlow/600.css";
import "@fontsource/barlow/700.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import { App } from "./App";
import "./styles.css";
import "./product.css";
import "./r6.css";
import "./r7.css";
import "./r8.css";
import "./r10.css";
import "./r12.css";
import "./r13.css";
import "./r15.css";

/** A render error shows a plain panel with a reload, never a blank page. */
class Boundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(e: unknown) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="crash" role="alert">
        <h1>This page failed to draw.</h1>
        <p>Nothing was sent from your wallet. The vault and its limits are on chain and unaffected. Reload to try again.</p>
        <p className="crash-detail">{this.state.error}</p>
        <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}

createRoot(document.getElementById("root")!).render(
  <Boundary>
    <App />
  </Boundary>,
);
