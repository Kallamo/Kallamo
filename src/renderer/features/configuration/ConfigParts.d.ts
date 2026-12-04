import type { ComponentType, ReactNode, Ref } from 'react';

type Icon = ComponentType<{ className?: string }>;

export function ConfigSection(props: {
  id?: string;
  sectionRef?: Ref<HTMLElement>;
  icon?: Icon;
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  status?: ReactNode;
  children?: ReactNode;
  className?: string;
  embedded?: boolean;
}): ReactNode;

export const REASON_LIMIT: number;
export function ReasonInput(props: { value: string; onChange(value: string): void; label?: string; className?: string }): ReactNode;
export function FieldLabel(props: { children?: ReactNode; htmlFor?: string; className?: string }): ReactNode;
export function Help(props: { children?: ReactNode; className?: string }): ReactNode;

export function UnitNumberField(props: {
  label?: ReactNode;
  unit?: ReactNode;
  help?: ReactNode;
  value: any;
  onChange(value: any): void;
  onCommit?(value: any): void;
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
  className?: string;
  inputClassName?: string;
}): ReactNode;

export function SettingsList(props: { children?: ReactNode; className?: string }): ReactNode;
export function SwitchRow(props: { label: ReactNode; description?: ReactNode; checked: boolean; onChange(checked: boolean): void; disabled?: boolean }): ReactNode;
export function ChoiceCard(props: { selected: boolean; onSelect(): void; title: ReactNode; description?: ReactNode; icon?: Icon; name?: string }): ReactNode;
export function Track(props: { percent: number; color?: string; className?: string; label?: string; min?: number; max?: number; value?: number }): ReactNode;
export function formatNumber(value: number): string;
export function formatSigned(value: number): string;

export function ShareSlider(props: {
  label?: ReactNode;
  value: number;
  summary?: ReactNode;
  leftLabel?: ReactNode;
  rightLabel?: ReactNode;
  help?: ReactNode;
  onChange(value: number): void;
  onCommit?(value: number): void;
  min?: number;
  max?: number;
  step?: number;
}): ReactNode;

export function RuleToken(props: { icon?: Icon; children?: ReactNode; tooltip?: string; className?: string }): ReactNode;
export function ColorMark(props: { icon: Icon; color: string; size?: string }): ReactNode;
export function EmptyRules(props: { icon: Icon; title: ReactNode; text: ReactNode; action?: ReactNode }): ReactNode;
export function DialogSection(props: { icon?: Icon; title: string; aside?: ReactNode; children?: ReactNode }): ReactNode;
export function DialogFooter(props: { hint?: ReactNode; children?: ReactNode }): ReactNode;
export function DialogLabel(props: { children?: ReactNode; htmlFor?: string }): ReactNode;
