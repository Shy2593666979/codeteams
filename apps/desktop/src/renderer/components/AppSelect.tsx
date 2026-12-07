import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { useTr } from "../lib/i18n";

export interface AppSelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
  badge?: string;
  icon?: React.ReactNode;
  disabled?: boolean;
}

interface AppSelectProps<T extends string = string> {
  value: T;
  options: Array<AppSelectOption<T>>;
  onChange: (value: T) => void;
  placeholder?: string;
  ariaLabel?: string;
  size?: "sm" | "md" | "lg";
  disabled?: boolean;
  className?: string;
  menuMinWidth?: number;
}

export function AppSelect<T extends string = string>({
  value,
  options,
  onChange,
  placeholder,
  ariaLabel,
  size = "md",
  disabled = false,
  className = "",
  menuMinWidth,
}: AppSelectProps<T>) {
  const tr = useTr();
  const resolvedPlaceholder = placeholder ?? tr("请选择...", "Select...");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [menuPos, setMenuPos] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
    flipped: boolean;
  } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const selectedOption = options.find((o) => o.value === value) ?? null;

  const updatePosition = () => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const gap = 6;
    const width = Math.max(rect.width, menuMinWidth ?? 0);
    const spaceBelow = window.innerHeight - rect.bottom - gap - 12;
    const spaceAbove = rect.top - gap - 12;
    const estHeight = Math.min(300, options.length * 42 + 12);
    const flip = spaceBelow < Math.min(estHeight, 180) && spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(300, flip ? spaceAbove : spaceBelow));
    const left = Math.max(
      10,
      Math.min(rect.left, window.innerWidth - width - 10)
    );
    const top = flip ? rect.top - gap : rect.bottom + gap;
    setMenuPos({ top, left, width, maxHeight, flipped: flip });
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const idx = options.findIndex((o) => o.value === value);
    setActiveIndex(idx >= 0 ? idx : 0);
  }, [open, value, options.length]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: MouseEvent) => {
      const target = ev.target as Node | null;
      if (
        target &&
        (triggerRef.current?.contains(target) ||
          menuRef.current?.contains(target))
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onWindowChange = () => updatePosition();
    const onScroll = (ev: Event) => {
      const target = ev.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onWindowChange);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onWindowChange);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  const handleTriggerKeyDown = (ev: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const delta = ev.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((prev) => {
        const next = (prev + delta + options.length) % Math.max(1, options.length);
        return next;
      });
    } else if (ev.key === "Enter" || ev.key === " ") {
      if (open && activeIndex >= 0 && options[activeIndex] && !options[activeIndex]!.disabled) {
        ev.preventDefault();
        onChange(options[activeIndex]!.value);
        setOpen(false);
      }
    }
  };

  const sizeClass =
    size === "sm"
      ? "h-[30px] px-2.5 text-[12.5px] rounded-[8px]"
      : size === "lg"
        ? "h-[40px] px-3 text-[14px] rounded-[10px]"
        : "h-[36px] px-3 text-[13.5px] rounded-[9px]";

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
        onKeyDown={handleTriggerKeyDown}
        className={`ct-app-select-trigger inline-flex items-center justify-between gap-2 w-full bg-white border text-left shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition focus:outline-none disabled:opacity-50 disabled:cursor-not-allowed ${sizeClass} ${
          open
            ? "border-[#141518] ring-2 ring-[#141518]/10"
            : "border-slate-900/[0.11] hover:border-slate-900/[0.22] hover:bg-[#FAFBFD]"
        } ${className}`}
      >
        <span className="flex items-center gap-2 min-w-0 flex-1">
          {selectedOption?.icon && (
            <span className="inline-flex items-center justify-center shrink-0">
              {selectedOption.icon}
            </span>
          )}
          <span
            className={`truncate ${
              selectedOption
                ? "text-[#141518] font-medium"
                : "text-[#94A3B8] font-normal"
            }`}
          >
            {selectedOption?.label ?? resolvedPlaceholder}
          </span>
          {selectedOption?.badge && (
            <span className="px-1.5 py-0 rounded bg-[#F4F5F8] text-[#71717A] text-[10.5px] font-medium shrink-0">
              {selectedOption.badge}
            </span>
          )}
        </span>
        <ChevronDown
          size={size === "sm" ? 13 : 14.5}
          strokeWidth={1.9}
          className={`text-[#71717A] shrink-0 transition-transform duration-150 ${
            open ? "rotate-180 text-[#141518]" : ""
          }`}
        />
      </button>

      {open &&
        menuPos &&
        createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel}
            style={{
              position: "fixed",
              left: menuPos.left,
              top: menuPos.top,
              width: menuPos.width,
              maxHeight: menuPos.maxHeight,
              transform: menuPos.flipped ? "translateY(-100%)" : undefined,
            }}
            className="ct-app-select-menu z-[120] overflow-y-auto rounded-[12px] border border-slate-900/[0.09] bg-white p-1.5 shadow-[0_14px_34px_rgba(15,23,42,0.12),0_2px_8px_rgba(15,23,42,0.05)]"
          >
            {options.length === 0 ? (
              <div className="px-3 py-2 text-[12.5px] text-[#94A3B8] text-center">
                {tr("暂无可选项", "No options available")}
              </div>
            ) : (
              options.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isHighlighted = idx === activeIndex;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={opt.disabled}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => {
                      if (opt.disabled) return;
                      onChange(opt.value);
                      setOpen(false);
                      triggerRef.current?.focus();
                    }}
                    className={`w-full px-2.5 py-2 rounded-[8px] flex items-center justify-between gap-2.5 text-left transition disabled:opacity-40 disabled:cursor-not-allowed ${
                      isSelected
                        ? "bg-[#F3F4F6] text-[#141518]"
                        : isHighlighted
                          ? "bg-[#F8FAFC] text-[#141518]"
                          : "text-[#27272A] hover:bg-[#F8FAFC]"
                    }`}
                  >
                    <span className="flex items-start gap-2 min-w-0 flex-1">
                      {opt.icon && (
                        <span className="inline-flex items-center justify-center shrink-0 mt-[1px]">
                          {opt.icon}
                        </span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`text-[13px] truncate ${
                              isSelected ? "font-semibold" : "font-medium"
                            }`}
                          >
                            {opt.label}
                          </span>
                          {opt.badge && (
                            <span className="px-1.5 py-0 rounded bg-slate-900/[0.06] text-[#71717A] text-[10.5px] font-medium shrink-0">
                              {opt.badge}
                            </span>
                          )}
                        </span>
                        {opt.description && (
                          <span className="block text-[11.5px] text-[#71717A] leading-snug mt-0.5">
                            {opt.description}
                          </span>
                        )}
                      </span>
                    </span>
                    {isSelected && (
                      <Check
                        size={14}
                        strokeWidth={2.2}
                        className="text-[#141518] shrink-0"
                      />
                    )}
                  </button>
                );
              })
            )}
          </div>,
          document.body
        )}
    </>
  );
}
