import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** Markdown as Mission draws it. No raw HTML: react-markdown leaves it out. */
export function Markdown({ children }: { children: string }) {
  return (
    <div className="text-sm leading-relaxed [&_a]:underline [&_a]:underline-offset-2 [&_code]:font-mono [&_code]:text-xs [&_li]:ml-4 [&_ol]:list-decimal [&_p]:my-1.5 [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-sm [&_pre]:bg-muted [&_pre]:p-2 [&_ul]:list-disc">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{children}</ReactMarkdown>
    </div>
  );
}
