declare module 'katex' {
  export interface KatexRenderOptions {
    displayMode?: boolean;
    throwOnError?: boolean;
    strict?: boolean | 'ignore' | 'warn' | 'error';
    trust?: boolean;
    maxExpand?: number;
    maxSize?: number;
    output?: 'html' | 'mathml' | 'htmlAndMathml';
  }
  const katex: {
    renderToString(tex: string, options?: KatexRenderOptions): string;
  };
  export default katex;
}

declare module 'katex/dist/katex.min.css';
