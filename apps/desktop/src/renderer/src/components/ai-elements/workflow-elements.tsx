// Compositions from the shadcn AI Elements base documentation, MIT.
import {
  Bot,
  Brain,
  CircleCheck,
  CircleX,
  FlaskConical,
  Globe,
  ListTodo,
  Route,
  Terminal as TerminalIcon,
  Wrench,
} from "lucide-react";
import { type ComponentProps, useState } from "react";
import { CodeBlock, CodeBlockContent } from "./code-block";
import { Marker, MarkerContent, MarkerIcon } from "./marker";
import {
  classes,
  ElementHeader,
  type ElementHeaderProps,
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  type TraceCollapsibleProps,
  type TraceContentProps,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "./trace";

type ElementKind =
  | "chain-of-thought"
  | "sources"
  | "stack-trace"
  | "subagent"
  | "terminal"
  | "test-results"
  | "tool"
  | "task"
  | "reasoning"
  | "plan";

function ElementRoot({ kind, className, ...props }: TraceCollapsibleProps & { kind: ElementKind }) {
  return (
    <Trace>
      <TraceCollapsible
        className={classes("ai-element", className)}
        data-ai-element={kind}
        {...props}
      />
    </Trace>
  );
}

export function ChainOfThought(props: TraceCollapsibleProps) {
  return <ElementRoot kind="chain-of-thought" {...props} />;
}
export function Sources(props: TraceCollapsibleProps) {
  return <ElementRoot kind="sources" {...props} />;
}
export function StackTrace(props: TraceCollapsibleProps) {
  return <ElementRoot kind="stack-trace" {...props} />;
}
export function Subagent(props: TraceCollapsibleProps) {
  return <ElementRoot kind="subagent" {...props} />;
}
export function Terminal(props: TraceCollapsibleProps) {
  return <ElementRoot kind="terminal" {...props} />;
}
export function TestResults(props: TraceCollapsibleProps) {
  return <ElementRoot kind="test-results" {...props} />;
}
export function Tool(props: TraceCollapsibleProps) {
  return <ElementRoot kind="tool" {...props} />;
}
export function Task(props: TraceCollapsibleProps) {
  return <ElementRoot kind="task" {...props} />;
}
export function Plan({ isStreaming, ...props }: TraceCollapsibleProps & { isStreaming?: boolean }) {
  return <ElementRoot kind="plan" data-streaming={isStreaming || undefined} {...props} />;
}
export function Reasoning({
  isStreaming,
  duration,
  open,
  defaultOpen,
  onOpenChange,
  ...props
}: TraceCollapsibleProps & { isStreaming?: boolean; duration?: number }) {
  const [personOpen, setPersonOpen] = useState<boolean>();
  return (
    <ElementRoot
      kind="reasoning"
      data-streaming={isStreaming || undefined}
      data-duration={duration}
      open={open ?? personOpen ?? isStreaming ?? defaultOpen ?? false}
      onOpenChange={(next) => {
        setPersonOpen(next);
        onOpenChange?.(next);
      }}
      {...props}
    />
  );
}

export function ChainOfThoughtHeader(props: ElementHeaderProps) {
  return <ElementHeader icon={<Route size={14} />} {...props} />;
}
export function SourcesHeader(props: ElementHeaderProps) {
  return <ElementHeader icon={<Globe size={14} />} {...props} />;
}
export function StackTraceHeader(props: ElementHeaderProps) {
  return <ElementHeader icon={<CircleX size={14} />} status="error" {...props} />;
}
export function SubagentHeader(props: ElementHeaderProps) {
  return <ElementHeader icon={<Bot size={14} />} {...props} />;
}
export function TerminalHeader(props: ElementHeaderProps) {
  return <ElementHeader icon={<TerminalIcon size={14} />} {...props} />;
}
export function TestResultsHeader(props: ElementHeaderProps) {
  return <ElementHeader icon={<FlaskConical size={14} />} {...props} />;
}
export function ToolHeader(props: ElementHeaderProps) {
  return <ElementHeader icon={<Wrench size={14} />} {...props} />;
}
export function TaskHeader(props: ElementHeaderProps) {
  return <ElementHeader icon={<ListTodo size={14} />} {...props} />;
}
export function PlanHeader(props: ElementHeaderProps) {
  return <ElementHeader icon={<Route size={14} />} {...props} />;
}
export function ReasoningHeader(props: ElementHeaderProps) {
  return <ElementHeader icon={<Brain size={14} />} {...props} />;
}

export const ChainOfThoughtContent = TraceCollapsibleContent;
export const SourcesContent = TraceCollapsibleContent;
export const StackTraceContent = TraceCollapsibleContent;
export const SubagentContent = TraceCollapsibleContent;
export const TestResultsContent = TraceCollapsibleContent;
export const ToolContent = TraceCollapsibleContent;
export const TaskContent = TraceCollapsibleContent;
export const PlanContent = TraceCollapsibleContent;
export const ReasoningContent = TraceCollapsibleContent;
export const ChainOfThoughtStep = TraceLine;
export const TaskItem = TraceLine;
export const ReasoningTrigger = ReasoningHeader;
export const TaskTrigger = TaskHeader;
export const SourcesTrigger = SourcesHeader;
export const Agent = Subagent;
export const AgentHeader = SubagentHeader;
export const AgentContent = SubagentContent;
export const AgentTools = Trace;
export const AgentTool = TraceLine;

export function Source({ children, className, ...props }: ComponentProps<"a">) {
  return (
    <a className={classes("ai-source", className)} {...props}>
      <TraceLine>
        <TraceIcon>
          <Globe size={14} />
        </TraceIcon>
        <TraceTitle>{children}</TraceTitle>
      </TraceLine>
    </a>
  );
}

export function TerminalContent({ children, ...props }: TraceContentProps) {
  return (
    <TraceCollapsibleContent {...props}>
      {typeof children === "string" ? (
        <CodeBlock size="sm">
          <CodeBlockContent wrap>{children}</CodeBlockContent>
        </CodeBlock>
      ) : (
        children
      )}
    </TraceCollapsibleContent>
  );
}

export function ToolInput({ children, ...props }: ComponentProps<typeof CodeBlockContent>) {
  return (
    <CodeBlock size="sm">
      <CodeBlockContent wrap {...props}>
        {children}
      </CodeBlockContent>
    </CodeBlock>
  );
}
export const ToolOutput = ToolInput;

export function Queue({ className, ...props }: ComponentProps<"div">) {
  return <Trace className={classes("ai-queue", className)} data-ai-element="queue" {...props} />;
}
export const QueueSection = TraceCollapsible;
export function QueueSectionHeader(props: ElementHeaderProps) {
  return <ElementHeader icon={<ListTodo size={14} />} {...props} />;
}
export const QueueSectionContent = TraceCollapsibleContent;
export const QueueSectionTrigger = QueueSectionHeader;
export const QueueSectionLabel = TraceLine;
export const QueueList = Trace;
export const QueueItem = TraceLine;
export const QueueItemIndicator = TraceIcon;
export const QueueItemContent = TraceTitle;
export const QueueHeader = QueueSectionHeader;
export const QueueContent = QueueSectionContent;

export function Checkpoint(props: ComponentProps<"div">) {
  return <Marker variant="separator" data-ai-element="checkpoint" {...props} />;
}
export const CheckpointContent = MarkerContent;
export const CheckpointIcon = MarkerIcon;
export function CheckpointTrigger({
  className,
  type = "button",
  ...props
}: ComponentProps<"button">) {
  return <button type={type} className={classes("ai-checkpoint-trigger", className)} {...props} />;
}

export function CompletedIcon() {
  return <CircleCheck size={14} />;
}
