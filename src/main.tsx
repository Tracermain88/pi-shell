/**
 * ============================================================
 * 【模块说明】Pi Shell React 前端挂载入口与全局错误边界
 * ============================================================
 */
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { initProseDensity } from './utils/proseDensity';

// 启动前即刻同步用户偏好的对话阅读字号与行高（防首帧跳动）
initProseDensity();

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

/** 轻量级全局错误边界：万一发生未预料的前端异常，提供清晰恢复入口而非整页白屏 */
class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || '界面渲染发生未知异常',
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="h-screen w-screen bg-white text-[#18181B] flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-2xl border border-[#ECECEE] bg-[#FAFAFB] p-6 space-y-3 text-center">
            <div className="text-[14px] font-semibold">Pi Shell 界面遇到渲染异常</div>
            <p className="text-[12px] text-zinc-500 font-mono break-all">
              {this.state.errorMessage}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-2 inline-flex items-center justify-center h-8 px-4 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[12.5px] font-medium cursor-pointer"
            >
              重新加载界面
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </React.StrictMode>
);
