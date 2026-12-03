import { Component, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";

export class ErrorBoundary extends Component<
  { resetKey?: string; children: ReactNode },
  { error: string }
> {
  state = { error: "" };
  static getDerivedStateFromError(err: Error) {
    return { error: err?.message || "页面渲染出错" };
  }
  componentDidUpdate(prevProps: { resetKey?: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: "" });
    }
  }
  render() {
    if (this.state.error) {
      return (
        <div className="error-boundary">
          <TriangleAlert size={28} />
          <strong>页面加载出现异常</strong>
          <p>{this.state.error}</p>
          <div className="row-actions">
            <button
              className="primary"
              onClick={() => this.setState({ error: "" })}
            >
              重试渲染
            </button>
            <button
              onClick={() => {
                this.setState({ error: "" });
                location.hash = "home";
              }}
            >
              返回概览
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
