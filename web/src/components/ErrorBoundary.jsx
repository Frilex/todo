import { Component } from 'react';

// Shows a message instead of a blank page if a part of the app crashes.
export default class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error(error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="crash">
        <p>Hier ist leider etwas schiefgelaufen.</p>
        <p className="muted small">{String(this.state.error.message || this.state.error)}</p>
        <button className="btn primary" onClick={() => window.location.reload()}>
          Neu laden
        </button>
      </div>
    );
  }
}
