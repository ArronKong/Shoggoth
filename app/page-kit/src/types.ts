import type {
  ChangeEvent,
  CSSProperties,
  FocusEvent,
  FormEvent,
  JSX,
  KeyboardEvent,
  MouseEvent,
  PointerEvent,
  ReactNode,
  RefObject,
  SyntheticEvent,
} from "react";

export type {
  ChangeEvent,
  CSSProperties,
  FocusEvent,
  FormEvent,
  JSX,
  KeyboardEvent,
  MouseEvent,
  PointerEvent,
  ReactNode,
  RefObject,
  SyntheticEvent,
};

export type PageWidth = "column" | "wide" | "full";
export type Tone = "success" | "warning" | "danger";
export type CalloutTone = "info" | Tone;
export type StatusTone = "success" | "warning" | "danger" | "accent" | "neutral";

export interface GrokTextStyle {
  readonly fontSize: string;
  readonly lineHeight: string;
  readonly letterSpacing: string;
  readonly fontVariationSettings?: string;
}

export interface GrokPalette {
  readonly bg: {
    readonly base: string;
    readonly subtle: string;
    readonly elevated: string;
  };
  readonly text: {
    readonly primary: string;
    readonly secondary: string;
    readonly tertiary: string;
    readonly onColor: string;
    readonly onPrimary: string;
    readonly accent: string;
    readonly success: string;
    readonly warning: string;
    readonly danger: string;
    readonly accentDeep: string;
    readonly successDeep: string;
    readonly warningDeep: string;
    readonly dangerDeep: string;
  };
  readonly fill: {
    readonly primary: string;
    readonly primaryHover: string;
    readonly secondary: string;
    readonly secondaryHover: string;
    readonly hover: string;
    readonly pressed: string;
    readonly accent: string;
    readonly controlChecked: string;
    readonly accentSubtle: string;
    readonly successSubtle: string;
    readonly warningSubtle: string;
    readonly dangerSubtle: string;
  };
  readonly border: {
    readonly subtle: string;
    readonly weak: string;
    readonly default: string;
    readonly strong: string;
    readonly focus: string;
  };
}

export interface GrokDataViz {
  readonly categorical: readonly string[];
  readonly other: string;
  readonly negative: string;
  readonly singleSeriesRest: string;
  readonly areaAlpha: string;
  readonly bandAlpha: string;
  readonly blueTint: string;
  readonly blue5: string;
  readonly sequential: readonly string[];
  readonly diverging: readonly string[];
}

export type GrokWeightScale = {
  readonly regular: 400 | 425;
  readonly medium: 500;
  readonly semibold: 600;
};

export interface GrokTheme extends GrokPalette {
  readonly kind: "light" | "dark";
  readonly font: {
    readonly family: string;
    readonly mono: string;
    readonly heading1: GrokTextStyle;
    readonly heading2: GrokTextStyle;
    readonly heading3: GrokTextStyle;
    readonly body1: GrokTextStyle;
    readonly subtext: GrokTextStyle;
    readonly table: GrokTextStyle;
    readonly metric: GrokTextStyle;
    readonly body2: GrokTextStyle;
    readonly label: GrokTextStyle;
    readonly caption: GrokTextStyle;
    readonly code: GrokTextStyle;
  };
  readonly weight: GrokWeightScale;
  readonly radius: {
    readonly sm: 4;
    readonly md: 8;
    readonly lg: 12;
    readonly xl: 16;
    readonly full: 9999;
  };
  readonly motion: {
    readonly hover: string;
    readonly easing: string;
  };
  readonly dataviz: GrokDataViz;
  readonly chart: readonly [string, string, string, string];
}

export type PageTheme = GrokTheme;

export interface PagePreviewCard {
  kind: string;
  title?: string;
  subline?: string;
  source?: string | readonly string[];
  photos?: readonly string[];
}

export interface PageProps {
  title: string;
  summary?: string;
  sources?: readonly string[];
  width?: PageWidth;
  lang?: string;
  palette?: readonly string[];
  preview?: PagePreviewCard;
  children?: ReactNode;
}

export interface SectionProps {
  heading?: string;
  id?: string;
  caption?: string;
  actions?: ReactNode;
  collapsible?: boolean;
  defaultOpen?: boolean;
  children?: ReactNode;
}

export interface TextProps {
  children?: ReactNode;
}

export interface CalloutProps {
  lead?: string;
  tone?: CalloutTone;
  children?: ReactNode;
}

export interface TableOfContentsItem {
  label: string;
  id?: string;
  depth?: number;
}

export interface TableOfContentsProps {
  items: readonly TableOfContentsItem[];
  title?: string;
}

export type DividerProps = Record<string, never>;

export interface ChecklistItem {
  text: string;
  done?: boolean;
  meta?: string;
}

export interface ChecklistProps {
  items: readonly ChecklistItem[];
}

export interface Row {
  lead?: string;
  title: string;
  detail?: string;
  meta?: string;
  status?: {
    label: string;
    tone?: Tone;
  };
}

export interface RowsProps {
  rows: readonly Row[];
}

export type TableCell =
  | string
  | {
      text: string;
      tone?: Tone;
    }
  | ReactNode;

export interface TableProps {
  columns: readonly string[];
  rows: readonly (readonly TableCell[])[];
  emphasis?: number;
  align?: readonly ("auto" | "start" | "end")[];
}

export type ListItem =
  | string
  | {
      text: ReactNode;
      items?: readonly ListItem[];
      bullets?: boolean;
    };

export interface ListProps {
  items: readonly ListItem[];
}

export type ListMarker = "pro" | "con";

export interface BulletListProps extends ListProps {
  marker?: ListMarker;
}

export interface Step {
  title: ReactNode;
  detail?: ReactNode;
}

export interface StepsProps {
  steps: readonly Step[];
}

export interface Link {
  title: string;
  site?: string;
  date?: string;
  href: string;
  mark?: string;
}

export interface LinkCardsProps {
  links: readonly Link[];
  numbered?: boolean;
}

export interface PropertyItem {
  label: string;
  value: ReactNode;
}

export interface PropertiesProps {
  items: readonly PropertyItem[];
}

export interface ProsConsProps {
  pros: readonly ListItem[];
  cons: readonly ListItem[];
  prosHeading?: string;
  consHeading?: string;
}

export interface StatusProps {
  tone?: StatusTone;
  children: ReactNode;
}

export interface QuoteProps {
  children?: ReactNode;
  cite?: string;
}

export interface CodeBlockProps {
  children: string;
  maxHeight?: number;
}

export type AvatarSize = 24 | 28 | 32;

export interface AvatarProps {
  name: string;
  size?: AvatarSize;
  neutral?: boolean;
}

export interface AvatarPerson {
  name: string;
}

export interface AvatarStackProps {
  people: readonly AvatarPerson[];
  max?: number;
  size?: AvatarSize;
  label?: string;
}

export type GridColumns = 2 | 3 | 4 | 5 | 6 | 7;

export interface GridProps {
  columns?: GridColumns;
  joined?: boolean;
  plain?: boolean;
  children?: ReactNode;
}

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: string;
  count?: number;
}

export interface SegmentedProps<T extends string = string> {
  options: readonly (T | SegmentedOption<T>)[];
  value: T;
  onChange: (value: T) => void;
}

export interface Metric {
  value: string;
  label: string;
  detail?: string;
  tone?: Tone;
}

export interface MetricsProps {
  metrics: readonly Metric[];
}

export type ButtonVariant = "primary" | "quiet";

export interface ButtonProps {
  label: string;
  onClick: () => void;
  variant?: ButtonVariant;
  disabled?: boolean;
  icon?: "refresh";
  failure?: "tooltip" | "dialog";
}

export interface InputProps {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: "text" | "number";
}

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
}

export interface SelectProps<T extends string = string> {
  label?: string;
  options: readonly (T | SelectOption<T>)[];
  value: T;
  onChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
}

export interface ToggleProps {
  label?: string;
  value: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}

export interface CheckboxProps {
  label?: string;
  value: boolean;
  disabled?: boolean;
}

export interface StepperProps {
  step: number;
  count: number;
  onChange: (step: number) => void;
  noun?: string;
}

export type ConfirmIntent = "neutral" | "primary" | "warning" | "destructive";
export type ConfirmPresentation = "inline" | "dialog";
export type ConfirmStatus = "working" | "done" | "failed";

export interface ConfirmDetail {
  label: string;
  value: string;
}

export interface ConfirmSecondary {
  label: string;
  onSelect: () => void | Promise<unknown>;
}

export interface ConfirmDontAskAgain {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
}

export interface ConfirmProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  details?: readonly ConfirmDetail[];
  intent?: ConfirmIntent;
  confirmLabel: string;
  cancelLabel?: string;
  secondary?: ConfirmSecondary;
  dontAskAgain?: ConfirmDontAskAgain;
  onConfirm: () => void | Promise<unknown>;
  failedText?: string;
  presentation?: ConfirmPresentation;
}

export interface ConfirmButtonProps {
  label: string;
  title?: string;
  description?: string;
  details?: readonly ConfirmDetail[];
  intent?: ConfirmIntent;
  confirmLabel?: string;
  cancelLabel?: string;
  secondary?: ConfirmSecondary;
  dontAskAgain?: ConfirmDontAskAgain;
  onConfirm: () => void | Promise<unknown>;
  status?: ConfirmStatus;
  doneText?: string;
  failedText?: string;
  presentation?: ConfirmPresentation;
}

export type FloatingEdge = "top" | "bottom";
export type FloatingAlign = "start" | "center" | "end";

export interface FloatingProps {
  edge?: FloatingEdge;
  align?: FloatingAlign;
  bar?: boolean;
  children?: ReactNode;
}

export interface BackToTopProps {
  label?: string;
}

export interface Bar {
  label: string;
  value: number;
  display: string;
  meta?: string;
}

export interface BarsProps {
  bars: readonly Bar[];
  emphasis?: number | "none";
}

export interface StackedBar {
  label: string;
  values: readonly number[];
  display?: string;
}

export interface StackedBarsProps {
  series: readonly string[];
  bars: readonly StackedBar[];
}

export interface ColumnPoint {
  label: string;
  value: number;
  display?: string;
}

export interface ColumnsProps {
  points: readonly ColumnPoint[];
  emphasis?: number | "none";
}

export interface LinePoint {
  label: string;
  value: number;
}

export interface LineSeries {
  label: string;
  values: readonly number[];
}

export interface LineAnnotation {
  at: number | "zero";
  label: string;
  line?: number;
  value?: number;
}

export interface LineChartProps {
  points: readonly LinePoint[];
  ceiling: number;
  floor?: number;
  unit?: string;
  format?: (value: number) => string;
  lines?: readonly LineSeries[];
  secondary?: {
    label: string;
    values: readonly number[];
  };
  labels?: readonly [string, string?];
  annotations?: readonly LineAnnotation[];
  legend?: boolean;
}

export interface PiePart {
  label: string;
  value: number;
  display?: string;
}

export interface PieProps {
  parts: readonly PiePart[];
  total?: boolean | number | string;
  label?: string;
}

export interface LegendProps {
  names: readonly string[];
  comparison?: readonly number[];
  dots?: boolean;
}

export interface ReferenceLine {
  value: number;
  label: string;
}

export interface ColumnSeriesEntry {
  name: string;
  values: readonly number[];
}

export interface ColumnSeriesProps {
  labels: readonly string[];
  series: readonly ColumnSeriesEntry[];
  stacked?: boolean;
  ceiling?: number;
  unit?: string;
  format?: (value: number) => string;
  reference?: ReferenceLine;
  legend?: boolean;
}

export interface ScatterPoint {
  x: number;
  y: number;
  label?: string;
  size?: number;
  series?: string;
}

export interface ScatterMeasure {
  name?: string;
  unit?: string;
  format?: (value: number) => string;
}

export interface ScatterAxis extends ScatterMeasure {
  floor?: number;
  ceiling?: number;
}

export interface ScatterProps {
  points: readonly ScatterPoint[];
  x?: ScatterAxis;
  y?: ScatterAxis;
  size?: ScatterMeasure;
  trend?: boolean;
  legend?: boolean;
}

export interface HeatmapProps {
  rows: readonly string[];
  columns: readonly string[];
  values: readonly number[][];
  max?: number;
}

export interface CalendarDay {
  date: string;
  value: number;
}

export interface CalendarHeatmapProps {
  days: readonly CalendarDay[];
  from?: string;
  to?: string;
  max?: number;
  note?: string;
}

export interface MatrixAxes {
  x: readonly [string, string];
  y?: readonly [string, string];
}

export interface MatrixPoint {
  label: string;
  x: number;
  y: number;
}

export interface Matrix2x2Props {
  axes: MatrixAxes;
  quadrants?: readonly [string, string, string, string];
  points: readonly MatrixPoint[];
}

export interface VennSet {
  label: string;
  count?: number | string;
  items?: readonly string[];
}

export interface VennProps {
  sets: readonly VennSet[];
  overlap?: number | string;
}

export interface DAGLayoutOptions {
  nodes: Array<{ id: string }>;
  edges: Array<{ from: string; to: string }>;
  direction?: "vertical" | "horizontal";
  nodeWidth?: number;
  nodeHeight?: number;
  rankGap?: number;
  nodeGap?: number;
  padding?: number;
}

export interface DAGLayoutNode {
  id: string;
  x: number;
  y: number;
  rank: number;
  order: number;
}

export interface DAGLayoutEdge {
  from: string;
  to: string;
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
  isBackEdge: boolean;
}

export interface DAGLayoutRank {
  rank: number;
  x: number;
  y: number;
  width: number;
  height: number;
  nodeIds: string[];
}

export interface DAGLayoutResult {
  nodes: DAGLayoutNode[];
  edges: DAGLayoutEdge[];
  ranks: DAGLayoutRank[];
  direction: "vertical" | "horizontal";
  width: number;
  height: number;
}

export type DiagramNodeKind = "box" | "decision" | "terminal" | "person";

export interface DiagramNode {
  id: string;
  label: string;
  detail?: string;
  kind?: DiagramNodeKind;
  avatar?: string;
  series?: number;
}

export interface DiagramEdge {
  from: string;
  to: string;
  label?: string;
  detail?: string;
  dashed?: boolean;
}

export interface DiagramProps {
  nodes: readonly DiagramNode[];
  edges: readonly DiagramEdge[];
  direction?: "horizontal" | "vertical";
}

export interface SequenceActor {
  id: string;
  label: string;
  detail?: string;
}

export interface SequenceMessage {
  from: string;
  to: string;
  label?: string;
  reply?: boolean;
}

export interface SequenceNote {
  note: string;
  over?: string;
}

export type SequenceRow = SequenceMessage | SequenceNote;

export interface SequenceProps {
  actors: readonly SequenceActor[];
  messages: readonly SequenceRow[];
}

export interface SvgArrowProps {
  from: readonly [number, number];
  to: readonly [number, number];
  bend?: number;
  color?: string;
  strokeWidth?: number;
}

export interface DayEvent {
  start: number;
  end: number;
  title: string;
  flag?: boolean;
  free?: boolean;
  selected?: boolean;
}

export interface DayViewProps {
  start: number;
  end: number;
  events: readonly DayEvent[];
  mark?: {
    at: number;
    label: string;
  };
}

export interface WeekEvent extends DayEvent {
  date: string;
}

export interface WeekViewProps {
  week: string;
  start: number;
  end: number;
  events: readonly WeekEvent[];
  today?: string;
  now?: number;
}

export interface MonthEvent {
  date: string;
  title: string;
}

export interface MonthViewProps {
  month: string;
  events: readonly MonthEvent[];
  today?: string;
}

export interface EquationProps {
  label?: string;
  children?: ReactNode;
}

export interface FracProps {
  num: ReactNode;
  den: ReactNode;
}

export interface PowProps {
  base: ReactNode;
  exp: ReactNode;
}

export interface ParenProps {
  open?: string;
  close?: string;
  children?: ReactNode;
}

export interface SqrtProps {
  children?: ReactNode;
}

export interface SumProps {
  from?: ReactNode;
  to?: ReactNode;
  sign?: string;
}

export interface ImageProps {
  src: string;
  alt: string;
  caption?: string;
  fit?: "contain" | "cover";
  width?: number | string;
  height?: number;
  ratio?: number | string;
}

export interface VideoProps {
  src: string;
  alt: string;
  poster?: string;
  caption?: string;
  autoplay?: boolean;
  loop?: boolean;
  controls?: boolean;
  fit?: "contain" | "cover";
  width?: number | string;
  height?: number;
  ratio?: number | string;
}

export interface AudioProps {
  src: string;
  alt: string;
  caption?: string;
  loop?: boolean;
  width?: number | string;
}

export interface GalleryPhoto {
  src: string;
  alt?: string;
}

export interface GalleryProps {
  photos: readonly GalleryPhoto[];
  height?: number;
}

export interface PhotoStripItem {
  image: string;
  alt?: string;
  title?: string;
  price?: string;
  note?: string;
  store?: string;
  storeMark?: string;
  rating?: number;
  reviews?: number | string;
  href?: string;
}

export interface PhotoStripProps {
  items: readonly PhotoStripItem[];
  tileWidth?: number;
  imageHeight?: number;
}

export interface PageHeroProps {
  children: ReactNode;
  eyebrow?: string;
  eyebrowMark?: string;
}

export type LinkButtonVariant = "button" | "text";

export interface LinkButtonProps {
  label: string;
  href: string;
  variant?: LinkButtonVariant;
  mark?: string;
}

export interface TextLinkProps {
  children: string;
  href: string;
  mark?: string;
}

export interface RatingSummaryProps {
  rating: number;
  reviews?: number | string;
}

export interface ProductItem {
  title: string;
  price?: string;
  note?: string;
  store?: string;
  storeMark?: string;
  rating?: number;
  reviews?: number | string;
  image?: string;
  alt?: string;
  badge?: string;
  href?: string;
}

export interface ProductCardProps extends ProductItem {
  imageHeight?: number;
  photos?: readonly GalleryPhoto[];
  details?: readonly PropertyItem[];
  viewLabel?: string;
  compact?: boolean;
  children?: ReactNode;
}

export interface ProductRowsProps {
  items: readonly ProductItem[];
}

export interface CardCarouselProps {
  children: ReactNode;
  label?: string;
}

export interface CardGridProps {
  children: ReactNode;
  label?: string;
}

export interface PageMetaProps {
  children: string;
}

export interface FootnoteProps {
  children: string;
}

export type SourceJson =
  | string
  | number
  | boolean
  | null
  | readonly SourceJson[]
  | { readonly [key: string]: SourceJson };

export interface LiveSource<T = SourceJson> {
  readonly value: T;
  readonly asOf: string;
  readonly fresh: boolean;
  readonly updating?: boolean;
  readonly error?: string;
}

export interface SourceStampProps {
  source: LiveSource<unknown>;
  visible?: boolean;
}
