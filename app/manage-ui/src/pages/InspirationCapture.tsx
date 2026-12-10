import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import ResizeSeparator from '../components/ResizeSeparator';
import styles from './InspirationPage.module.css';

const MIN_HEIGHT = 210;
const MAX_HEIGHT = 460;

export default function InspirationCapture({ children, disabled }: { children: ReactNode; disabled: boolean }) {
  const { t } = useTranslation();
  const id = useId();
  const capture = useRef<HTMLElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  const [measuredHeight, setMeasuredHeight] = useState(MIN_HEIGHT);
  const [resizing, setResizing] = useState(false);

  useLayoutEffect(() => {
    const element = capture.current;
    if (!element) return;
    const measure = () => setMeasuredHeight(Math.round(parseFloat(getComputedStyle(element).height)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return <section ref={capture} id={id} className={styles.capture} style={height === null ? undefined : { height }}
    data-inspiration-capture data-inspiration-resizing={resizing || undefined} aria-label={t('inspiration.capture')}
    onClick={event => {
      if (!(event.target as Element).closest('button, a, input, textarea, video, audio')) capture.current?.querySelector('textarea')?.focus();
    }}>
    {children}
    <ResizeSeparator
      orientation="horizontal"
      controls={id}
      label={t('inspiration.machine.resize')}
      min={MIN_HEIGHT}
      max={MAX_HEIGHT}
      value={height ?? measuredHeight}
      valueText={t('inspiration.machine.height', { height: measuredHeight })}
      className={styles.captureResize}
      data-inspiration-resize-handle
      disabled={disabled}
      onChange={setHeight}
      onReset={() => setHeight(null)}
      onDraggingChange={setResizing}
      getDragStart={() => {
        const element = capture.current;
        if (!element) return null;
        const currentHeight = parseFloat(getComputedStyle(element).height);
        return {
          value: currentHeight,
          scale: element.getBoundingClientRect().height / currentHeight || 1,
        };
      }}
    />
  </section>;
}
