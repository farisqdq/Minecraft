"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import Modal from "./Modal";
import styles from "./overlay.module.css";
import dash from "../dashboard/dashboard.module.css";

export type ConfirmRequest = {
  title: string;
  body: string;
  /**
   * What is about to be written, one line each with its amount — for a bulk
   * action, where "are you sure?" means nothing without the figures.
   */
  lines?: { label: string; amount: string }[];
  confirmLabel: string;
  /** Overrides the cancel wording; defaults to what fits the tone below. */
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
};

const HOLD_MS = 800;

/**
 * Destructive confirm: press and hold (pointer, or Enter/Space) for 800ms.
 * A fill grows across the button while held and drains back if released early.
 * A plain click does nothing.
 */
function HoldButton({ label, onDone }: { label: string; onDone: () => void }) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setHolding(false);
  };
  const start = () => {
    if (timer.current) return;
    setHolding(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      onDone();
    }, HOLD_MS);
  };
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (!e.repeat) start();
    }
  };
  const onKeyUp = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "Enter" || e.key === " ") stop();
  };

  return (
    <button
      type="button"
      className={`${dash.btn} ${dash.danger} ${styles.holdBtn} ${holding ? styles.holding : ""}`}
      aria-description="Press and hold to confirm"
      title="Press and hold to confirm"
      onPointerDown={(e) => {
        if (e.button === 0) start();
      }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onBlur={stop}
      onClick={(e) => e.preventDefault()}
    >
      <span className={styles.holdFill} aria-hidden="true" />
      <span className={styles.holdLabel}>{label}</span>
    </button>
  );
}

/**
 * Replaces window.confirm, which on a phone is a system alert that gives no
 * room to explain what is about to be deleted.
 */
export default function ConfirmDialog({
  request,
  onCancel,
}: {
  request: ConfirmRequest | null;
  onCancel: () => void;
}) {
  if (!request) return null;

  return (
    <Modal open title={request.title} subtitle={request.body} onClose={onCancel} narrow topLayer>
      {request.lines && request.lines.length > 0 && (
        <ul className={styles.confirmLines} data-confirm-lines="">
          {request.lines.map((l, i) => (
            <li key={i}>
              <span>{l.label}</span>
              <span className="num">{l.amount}</span>
            </li>
          ))}
        </ul>
      )}
      <div className={styles.confirmActions}>
        <button type="button" className={dash.btn} onClick={onCancel}>
          {/* "Keep it" only makes sense opposite a delete. */}
          {request.cancelLabel ?? (request.danger ? "Keep it" : "Cancel")}
        </button>
        {request.danger ? (
          <HoldButton
            label={request.confirmLabel}
            onDone={() => {
              request.onConfirm();
              onCancel();
            }}
          />
        ) : (
          <button
            type="button"
            className={`${dash.btn} ${dash.primary}`}
            onClick={() => {
              request.onConfirm();
              onCancel();
            }}
          >
            {request.confirmLabel}
          </button>
        )}
      </div>
    </Modal>
  );
}
