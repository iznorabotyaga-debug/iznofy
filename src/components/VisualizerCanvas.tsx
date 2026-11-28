import React, { useEffect, useRef } from 'react';

interface VisualizerProps {
  analyserRef: React.MutableRefObject<AnalyserNode | null>;
  isPlaying: boolean;
  height?: number;
  barCount?: number;
}

export const VisualizerCanvas: React.FC<VisualizerProps> = ({
  analyserRef,
  isPlaying,
  height = 56,
  barCount = 36,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const dataArray = new Uint8Array(64);
    let phase = 0;

    const render = () => {
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      const analyser = analyserRef.current;
      let hasSignal = false;
      if (analyser && isPlaying) {
        analyser.getByteFrequencyData(dataArray);
        for (let i = 0; i < dataArray.length; i++) {
          if (dataArray[i] > 4) {
            hasSignal = true;
            break;
          }
        }
      }

      phase += 0.06;
      const grad = ctx.createLinearGradient(0, 0, w, 0);
      grad.addColorStop(0, 'rgba(255, 255, 255, 0.85)');
      grad.addColorStop(0.5, 'rgba(110, 231, 183, 0.78)');
      grad.addColorStop(1, 'rgba(186, 230, 253, 0.78)');
      ctx.fillStyle = grad;

      const gap = 3;
      const barW = Math.max(2, (w - gap * (barCount - 1)) / barCount);

      for (let i = 0; i < barCount; i++) {
        let ratio = 0.08;
        if (hasSignal) {
          const bin = Math.min(dataArray.length - 1, Math.floor((i / barCount) * 44));
          ratio = Math.max(0.08, (dataArray[bin] / 255) * 0.96);
        } else if (isPlaying) {
          // Gentle procedural wave while buffering/starting
          ratio = 0.2 + 0.35 * Math.abs(Math.sin(phase + i * 0.32)) * Math.sin((i / barCount) * Math.PI);
        } else {
          ratio = 0.08 + 0.05 * Math.sin((i / barCount) * Math.PI);
        }

        const barH = Math.max(4, ratio * (h - 4));
        const x = i * (barW + gap);
        const y = (h - barH) / 2;

        ctx.beginPath();
        ctx.roundRect(x, y, barW, barH, 3);
        ctx.fill();
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [analyserRef, barCount, isPlaying]);

  return (
    <canvas
      ref={canvasRef}
      width={320}
      height={height}
      className="w-full opacity-90"
      style={{ height: `${height}px` }}
    />
  );
};
