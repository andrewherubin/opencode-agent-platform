import { Component, StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

type ErrorBoundaryState = { error: Error | null };

class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: { componentStack?: string }) {
    console.error("Quarterdeck UI crashed", error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 24, fontFamily: "ui-sans-serif, system-ui, sans-serif", color: "#e8ecf7", background: "#090d18", minHeight: "100%" }}>
          <h1 style={{ marginTop: 0 }}>Something went wrong</h1>
          <p style={{ color: "#9aa9c9" }}>The dashboard hit an unexpected error. Reload the page. If it keeps happening, check the Logs page or daemon logs.</p>
          <pre style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", background: "#131b31", padding: 12, borderRadius: 8, border: "1px solid #233055" }}>
            {String(this.state.error.message || this.state.error)}
          </pre>
          <button type="button" onClick={() => window.location.reload()} style={{ marginTop: 12, padding: "10px 14px", borderRadius: 10, border: "1px solid #3e5a98", background: "#2a3d6d", color: "#e8ecf7", cursor: "pointer" }}>
            Reload
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
