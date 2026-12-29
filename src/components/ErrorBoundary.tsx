import { Component, type ReactNode } from 'react';

interface State {
  error: Error | null;
}

/**
 * Fängt Fehler einer Seite ab: statt einer schwarzen App erscheint ein Hinweis,
 * Navigation und die übrigen Seiten bleiben bedienbar.
 */
export class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: string }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidUpdate(prev: { resetKey?: string }) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }

  componentDidCatch(error: Error) {
    console.error('Seitenfehler:', error);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="card page-error">
        <h3>Hoppla – diese Seite hat einen Fehler.</h3>
        <p className="small muted">Die anderen Seiten funktionieren weiter. Bitte melde den Fehler mit diesem Text:</p>
        <code>{this.state.error.message}</code>
        <button className="btn primary" onClick={() => location.reload()}>Neu laden</button>
      </div>
    );
  }
}
