import { memo, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { FocusEvent, KeyboardEvent, PointerEvent, ReactNode } from 'react';
import { motion, useMotionValue, useReducedMotion, useSpring, useTransform } from 'motion/react';
import type { MotionValue } from 'motion/react';

export interface Chapter {
  id: string;
  title: string;
  description?: ReactNode;
  meta?: ReactNode;
  level?: number;
}

interface ChapterScrubberProps<T extends Chapter> {
  chapters: readonly T[];
  side?: 'left' | 'right';
  peakLength?: number;
  restLength?: number;
  rowHeight?: number;
  radius?: number;
  currentIndex?: number;
  onActiveChange?: (chapter: T | null, index: number) => void;
  onSelect?: (chapter: T, index: number) => void;
  label?: string;
  className?: string;
}

const GAP = 12;
const POINTER_SPRING = { stiffness: 700, damping: 52, mass: 0.5 };
const STRENGTH_SPRING = { stiffness: 260, damping: 30, mass: 0.6 };
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

const Tick = memo(function Tick({ index, pointer, strength, radius, rest, peak, current }: {
  index: number;
  pointer: MotionValue<number>;
  strength: MotionValue<number>;
  radius: number;
  rest: number;
  peak: number;
  current: boolean;
}) {
  const rise = useTransform(() => {
    const distance = Math.abs(index - pointer.get());
    return distance < radius ? strength.get() * 0.5 * (1 + Math.cos(Math.PI * distance / radius)) : 0;
  });
  const width = useTransform(rise, [0, 1], [rest, peak]);
  const opacity = useTransform(rise, [0, 1], [current ? 0.9 : 0.35, 1]);
  const scaleY = useTransform(rise, [0, 1], [1, 1.4]);
  return <motion.span aria-hidden="true" className="asis-chapter-tick" style={{ width, opacity, scaleY }} />;
});

export function ChapterScrubber<T extends Chapter>({
  chapters, side = 'right', peakLength = 56, restLength = 14, rowHeight = 12, radius = 4,
  currentIndex = 0, onActiveChange, onSelect, label = 'Chapters', className,
}: ChapterScrubberProps<T>) {
  const reducedMotion = useReducedMotion();
  const listRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const buttonsRef = useRef<Array<HTMLButtonElement | null>>([]);
  const baseId = useId();
  const rawPointer = useMotionValue(0);
  const rawStrength = useMotionValue(0);
  const springPointer = useSpring(rawPointer, POINTER_SPRING);
  const springStrength = useSpring(rawStrength, STRENGTH_SPRING);
  const pointer = reducedMotion ? rawPointer : springPointer;
  const strength = reducedMotion ? rawStrength : springStrength;
  const last = chapters.length - 1;
  const [hovered, setHovered] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [placement, setPlacement] = useState({ side, minTop: 0, maxTop: 0, height: 0 });
  const activeIndex = hovered ?? focused ?? -1;
  const activeChapter = chapters[activeIndex] ?? null;
  const hasActiveMeta = activeChapter
    ? (typeof activeChapter.meta === 'string' ? activeChapter.meta.trim().length > 0 : Boolean(activeChapter.meta))
    : false;
  const rovingIndex = clamp(focused ?? currentIndex, 0, last);
  const resolvedSide = placement.side;

  useEffect(() => {
    onActiveChange?.(activeChapter, activeChapter ? activeIndex : -1);
  }, [activeChapter, activeIndex, onActiveChange]);

  useLayoutEffect(() => {
    const list = listRef.current;
    const card = cardRef.current;
    const win = list?.ownerDocument.defaultView;
    if (!list || !card || !win || !activeChapter) return;
    const measure = () => {
      const rect = list.getBoundingClientRect();
      const need = card.offsetWidth + GAP + 8;
      const roomLeft = rect.left;
      const roomRight = win.innerWidth - rect.right;
      const flip = side === 'left' ? roomLeft < need && roomRight >= need : roomRight < need && roomLeft >= need;
      const height = card.offsetHeight;
      setPlacement({
        side: flip ? (side === 'left' ? 'right' : 'left') : side,
        minTop: 8 - rect.top,
        maxTop: win.innerHeight - 8 - rect.top - height,
        height,
      });
    };
    measure();
    win.addEventListener('resize', measure);
    return () => win.removeEventListener('resize', measure);
  }, [activeChapter, side]);

  const top = useTransform(() => {
    const ideal = (pointer.get() + 0.5) * rowHeight - placement.height / 2;
    return clamp(ideal, placement.minTop, Math.max(placement.minTop, placement.maxTop));
  });
  const opacity = useTransform(strength, value => value);
  const scale = useTransform(strength, [0, 1], [0.97, 1]);
  const x = useTransform(strength, [0, 1], [resolvedSide === 'right' ? -6 : 6, 0]);

  const engage = (row: number) => {
    // Enter at the actual row, including when the pointer jumps straight to the last chapter.
    if (rawStrength.get() === 0) springPointer.jump(row);
    rawPointer.set(row);
    rawStrength.set(1);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch' || !listRef.current) return;
    const row = (event.clientY - listRef.current.getBoundingClientRect().top) / rowHeight - 0.5;
    engage(clamp(row, -0.5, last + 0.5));
    setHovered(clamp(Math.round(row), 0, last));
  };

  const handlePointerLeave = () => {
    setHovered(null);
    if (focused !== null) engage(focused);
    else rawStrength.set(0);
  };

  const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (event.currentTarget.contains(event.relatedTarget)) return;
    setFocused(null);
    if (hovered === null) rawStrength.set(0);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    let next = focused ?? rovingIndex;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowRight':
        next = Math.min(last, next + 1);
        break;
      case 'ArrowUp':
      case 'ArrowLeft':
        next = Math.max(0, next - 1);
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = last;
        break;
      default:
        return;
    }
    event.preventDefault();
    setHovered(null);
    engage(next);
    buttonsRef.current[next]?.focus();
  };

  if (last < 0) return null;

  return (
    <div
      className={['asis-chapter-scrubber', className].filter(Boolean).join(' ')}
      style={{ width: peakLength }}
      data-side={side}
    >
      <div
        ref={listRef}
        role="listbox"
        aria-label={label}
        aria-orientation="vertical"
        className="asis-chapter-list"
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        onPointerCancel={handlePointerLeave}
        onKeyDown={handleKeyDown}
        onBlur={handleBlur}
      >
        {chapters.map((chapter, index) => {
          const current = index === currentIndex;
          const chapterLabel = [chapter.title, chapter.meta, chapter.description]
            .filter(part => typeof part === 'string' && part.trim().length > 0).join('. ');
          return (
            <button
              key={chapter.id}
              ref={el => { buttonsRef.current[index] = el; }}
              id={`${baseId}-opt-${index}`}
              type="button"
              role="option"
              className="asis-chapter-option"
              aria-selected={current}
              aria-current={current ? 'location' : undefined}
              aria-label={chapterLabel}
              tabIndex={index === rovingIndex ? 0 : -1}
              style={{ height: rowHeight }}
              onFocus={() => {
                setFocused(index);
                setHovered(null);
                engage(index);
              }}
              onClick={() => onSelect?.(chapter, index)}
            >
              <Tick
                index={index}
                pointer={pointer}
                strength={strength}
                radius={radius}
                rest={restLength + (current ? 5 : 0) - (chapter.level === 3 ? 3 : 0)}
                peak={peakLength}
                current={current}
              />
            </button>
          );
        })}
      </div>
      {activeChapter && (
        <motion.div
          ref={cardRef}
          aria-hidden="true"
          className="asis-chapter-preview"
          data-side={resolvedSide}
          style={{
            top, opacity,
            x: reducedMotion ? 0 : x,
            scale: reducedMotion ? 1 : scale,
            ...(resolvedSide === 'right' ? { left: peakLength + GAP } : { right: peakLength + GAP }),
          }}
        >
          {hasActiveMeta && <div className="asis-chapter-meta">{activeChapter.meta}</div>}
          <div className="asis-chapter-title">{activeChapter.title}</div>
          {activeChapter.description && <p className="asis-chapter-description">{activeChapter.description}</p>}
        </motion.div>
      )}
    </div>
  );
}
