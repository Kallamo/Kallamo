import type { ComponentType, ReactNode } from 'react';

export interface SegmentedOption {
  value: any;
  label?: ReactNode;
  icon?: ComponentType<{ className?: string }>;
  iconClassName?: string;
  count?: number | null;
  tooltip?: string;
  disabled?: boolean;
}

export interface SegmentedControlProps {
  value: any;
  onChange(value: any): void;
  options: SegmentedOption[];
  label?: string;
  className?: string;
  disabled?: boolean;
  bare?: boolean;
  collapse?: 'sm' | 'md' | 'lg' | null;
}

declare const SegmentedControl: ComponentType<SegmentedControlProps>;
export default SegmentedControl;
