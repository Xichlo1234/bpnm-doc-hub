import { forwardRef, type ButtonHTMLAttributes } from 'react';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'outline' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size, loading, disabled, className, type = 'button', ...props },
  ref,
) {
  const classes = ['kt-btn', 'kt-btn--' + variant, size && 'kt-btn--' + size, className];
  return (
    <button
      {...props}
      ref={ref}
      type={type}
      className={classes.filter(Boolean).join(' ')}
      disabled={disabled || loading}
      aria-busy={loading || props['aria-busy']}
    />
  );
});
