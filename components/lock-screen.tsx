"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronUp, Delete, Lock } from "lucide-react";

type LockScreenProps = {
  ready: boolean;
  password: string;
  wallpaperUrl?: string;
  onUnlock: () => void;
};

const WEEKDAYS = "日一二三四五六";
const SWIPE_UNLOCK_DISTANCE = 60;

export function LockScreen({ ready, password, wallpaperUrl, onUnlock }: LockScreenProps) {
  const [now, setNow] = useState(() => new Date());
  const [stage, setStage] = useState<"lock" | "pin">("lock");
  const [digits, setDigits] = useState("");
  const [error, setError] = useState(false);
  const [shaking, setShaking] = useState(false);
  const [dragY, setDragY] = useState(0);
  const dragStartRef = useRef<number | null>(null);
  const unlockedRef = useRef(false);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const finishUnlock = () => {
    if (unlockedRef.current) return;
    unlockedRef.current = true;
    onUnlock();
  };

  const handleSwipeUp = () => {
    if (!ready || unlockedRef.current) return;
    if (password) {
      setDigits("");
      setError(false);
      setStage("pin");
    } else {
      finishUnlock();
    }
  };

  // 密码输满即校验；错误时抖动并清空重输。
  useEffect(() => {
    if (!password || digits.length !== password.length) return;
    if (digits === password) {
      finishUnlock();
      return;
    }
    setError(true);
    setShaking(true);
    const timer = window.setTimeout(() => {
      setDigits("");
      setShaking(false);
    }, 420);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [digits, password]);

  const timeText = `${now.getHours()}:${String(now.getMinutes()).padStart(2, "0")}`;
  const dateText = `${now.getMonth() + 1}月${now.getDate()}日 星期${WEEKDAYS[now.getDay()]}`;

  return (
    <main className="app-root lock-root">
      <section className="phone-shell-wrap lock-shell-wrap" aria-label="锁屏">
        <div className="phone-case">
          <div className="phone-frame">
            <div className="phone-shell lock-phone-screen">
              <div className={`lock-screen${stage === "pin" ? " lock-screen-pin" : ""}`}>
                <div
                  className="lock-screen-bg"
                  style={wallpaperUrl ? { backgroundImage: `url("${wallpaperUrl}")` } : undefined}
                />
                <div className="lock-screen-dim" />

                {stage === "lock" ? (
                  <div
                    className="lock-face"
                    style={{ transform: dragY ? `translateY(${dragY}px)` : undefined }}
                    onPointerDown={(event) => {
                      dragStartRef.current = event.clientY;
                      event.currentTarget.setPointerCapture(event.pointerId);
                    }}
                    onPointerMove={(event) => {
                      if (dragStartRef.current === null) return;
                      const delta = event.clientY - dragStartRef.current;
                      setDragY(delta < 0 ? Math.max(delta, -180) : 0);
                    }}
                    onPointerUp={() => {
                      if (dragY <= -SWIPE_UNLOCK_DISTANCE) handleSwipeUp();
                      dragStartRef.current = null;
                      setDragY(0);
                    }}
                    onPointerCancel={() => {
                      dragStartRef.current = null;
                      setDragY(0);
                    }}
                  >
                    <div className="lock-face-lock"><Lock size={17} strokeWidth={2} /></div>
                    <div className="lock-date">{dateText}</div>
                    <div className="lock-time">{timeText}</div>
                    <div className="lock-face-spacer" />
                    <button type="button" className="lock-swipe-hint" onClick={handleSwipeUp}>
                      <ChevronUp size={16} strokeWidth={2.2} />
                      <span>{ready ? "向上轻扫以解锁" : "加载中…"}</span>
                    </button>
                    <div className="lock-home-indicator" />
                  </div>
                ) : (
                  <div className="lock-pin">
                    <div className="lock-pin-title">输入密码</div>
                    <div className={`lock-pin-dots${shaking ? " lock-pin-dots-shake" : ""}`}>
                      {Array.from({ length: password.length }, (_, index) => (
                        <span key={index} className={`lock-pin-dot${index < digits.length ? " lock-pin-dot-filled" : ""}`} />
                      ))}
                    </div>
                    <div className="lock-pin-error">{error ? "密码错误，请再试一次" : " "}</div>
                    <div className="lock-pin-pad">
                      {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((key) => (
                        <button
                          key={key}
                          type="button"
                          className="lock-pin-key"
                          onClick={() => {
                            if (digits.length >= password.length) return;
                            setError(false);
                            setDigits((prev) => prev + key);
                          }}
                        >
                          {key}
                        </button>
                      ))}
                      <span />
                      <button
                        type="button"
                        className="lock-pin-key"
                        onClick={() => {
                          if (digits.length >= password.length) return;
                          setError(false);
                          setDigits((prev) => prev + "0");
                        }}
                      >
                        0
                      </button>
                      <button
                        type="button"
                        className="lock-pin-key lock-pin-key-plain"
                        aria-label="删除"
                        onClick={() => {
                          setError(false);
                          setDigits((prev) => prev.slice(0, -1));
                        }}
                      >
                        <Delete size={22} strokeWidth={1.6} />
                      </button>
                    </div>
                    <button
                      type="button"
                      className="lock-pin-cancel"
                      onClick={() => {
                        setStage("lock");
                        setDigits("");
                        setError(false);
                      }}
                    >
                      取消
                    </button>
                    <div className="lock-home-indicator" />
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
