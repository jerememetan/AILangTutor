// From Uiverse.io by Admin12121 - https://uiverse.io/Admin12121/soft-falcon-79
// MIT License, Copyright (c) Admin12121 (Admin12121)
import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import './LessonDock.css';

type DockButtonProps = Omit<ComponentPropsWithoutRef<'button'>, 'children' | 'className'> & {
  icon: LucideIcon;
  label: string;
  danger?: boolean;
};

export function LessonDockButton({ icon: Icon, label, danger = false, ...props }: DockButtonProps) {
  return (
    <button type="button" {...props} className={`lesson-dock-button${danger ? ' lesson-dock-danger' : ''}`}
      aria-label={label} title={label}>
      <span className="lesson-dock-icon" aria-hidden="true"><Icon /></span>
      <span className="lesson-dock-label" aria-hidden="true">{label}</span>
    </button>
  );
}

export default function LessonDock({ children }: { children: ReactNode }) {
  return <div className="lesson-quick-dock" role="group" aria-label="Lesson controls">{children}</div>;
}
