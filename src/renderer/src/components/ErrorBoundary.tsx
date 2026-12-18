import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    void window.codexvault
      ?.reportClientError({
        message: error.message || '界面渲染异常',
        stack: [error.stack, info.componentStack].filter(Boolean).join('\n')
      })
      .catch(() => undefined);
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <div className="boot-screen" role="alert">
        <strong>界面出现异常</strong>
        <p>{this.state.error.message || '未知错误'}</p>
        <div className="boot-screen__actions">
          <button className="btn btn--primary" onClick={() => window.location.reload()}>
            重新加载
          </button>
          <button className="btn btn--secondary" onClick={() => this.setState({ error: null })}>
            返回
          </button>
        </div>
      </div>
    );
  }
}
