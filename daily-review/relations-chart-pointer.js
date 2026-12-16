(() => {
  "use strict";

  function attach(canvas, readout, redraw) {
    canvas.classList.add("relations-chart-pointer");
    readout.classList.add("relations-chart-pointer-readout");
    if (!canvas.hasAttribute("tabindex")) canvas.tabIndex = 0;
    if (!readout.hasAttribute("aria-live")) readout.setAttribute("aria-live", "polite");

    let geometry = null;
    let hoverDate = null;
    let pinnedDate = null;
    let activePointer = null;
    let frame = null;

    function scheduleRedraw() {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        redraw();
      });
    }

    function selectedIndex() {
      const date = hoverDate ?? pinnedDate;
      if (date === null || !geometry) return -1;
      return geometry.points.findIndex((point) => point.date === date);
    }

    function dateAt(event, clampToPlot) {
      if (!geometry?.points.length) return null;
      const rect = canvas.getBoundingClientRect();
      const cursorX = event.clientX - rect.left;
      const cursorY = event.clientY - rect.top;
      const { left, right, top, bottom, x, points } = geometry;
      if (!clampToPlot && (cursorX < left || cursorX > right || cursorY < top || cursorY > bottom)) {
        return null;
      }
      let nearest = 0;
      let distance = Math.abs(cursorX - x(0));
      for (let index = 1; index < points.length; index += 1) {
        const candidate = Math.abs(cursorX - x(index));
        if (candidate < distance) {
          distance = candidate;
          nearest = index;
        }
      }
      return points[nearest].date;
    }

    function showHover(date) {
      if (hoverDate === date) return;
      hoverDate = date;
      scheduleRedraw();
    }

    function endDrag(event, shouldPin) {
      if (activePointer !== event.pointerId) return;
      if (shouldPin) pinnedDate = dateAt(event, true);
      activePointer = null;
      hoverDate = null;
      if (canvas.hasPointerCapture?.(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      scheduleRedraw();
    }

    function update(nextGeometry) {
      geometry = nextGeometry;
      if (!nextGeometry) {
        hoverDate = null;
        return;
      }
      const relevantDates = new Set(nextGeometry.points.map((point) => point.date));
      if (!relevantDates.has(hoverDate)) hoverDate = null;
      if (!relevantDates.has(pinnedDate)) pinnedDate = null;
    }

    function paint() {
      readout.hidden = !geometry?.points.length;
      if (readout.hidden) {
        readout.textContent = "";
        return null;
      }

      const index = selectedIndex();
      if (index < 0) {
        readout.textContent = geometry.idleText ?? "移动、拖动或按方向键查看数值";
        return null;
      }

      const { context, points, tracks, top, bottom, x, y, describe } = geometry;
      const point = points[index];
      const styles = window.getComputedStyle(canvas);
      const cssColor = (variable) => styles.getPropertyValue(variable).trim();
      const cursor = x(index);

      const description = describe(point);
      if (readout.textContent !== description) readout.textContent = description;
      context.save();
      context.strokeStyle = cssColor("--muted") || "#64748b";
      context.lineWidth = 1;
      context.setLineDash([3, 3]);
      context.beginPath();
      context.moveTo(cursor, top);
      context.lineTo(cursor, bottom);
      context.stroke();

      context.setLineDash([]);
      for (const track of tracks) {
        const value = point[track.key];
        if (!Number.isFinite(value)) continue;
        context.fillStyle = cssColor(track.color) || context.strokeStyle;
        context.beginPath();
        context.arc(cursor, y(value), 3.5, 0, Math.PI * 2);
        context.fill();
      }
      context.restore();
      return point;
    }

    function reset() {
      const pointerId = activePointer;
      activePointer = null;
      hoverDate = null;
      pinnedDate = null;
      if (pointerId !== null && canvas.hasPointerCapture?.(pointerId)) canvas.releasePointerCapture(pointerId);
      scheduleRedraw();
    }

    canvas.addEventListener("pointerdown", (event) => {
      if (activePointer !== null || event.isPrimary === false || event.button !== 0) return;
      const date = dateAt(event, false);
      if (date === null) return;
      activePointer = event.pointerId;
      try {
        canvas.setPointerCapture?.(event.pointerId);
      } catch (error) {
        if (error.name !== "NotFoundError") throw error;
      }
      showHover(date);
    });

    canvas.addEventListener("pointermove", (event) => {
      if (activePointer !== null && activePointer !== event.pointerId) return;
      if (activePointer === null && event.pointerType === "touch") return;
      showHover(dateAt(event, activePointer !== null));
    });

    canvas.addEventListener("pointerleave", () => {
      if (activePointer === null) showHover(null);
    });
    canvas.addEventListener("pointerup", (event) => endDrag(event, true));
    canvas.addEventListener("pointercancel", (event) => endDrag(event, false));
    canvas.addEventListener("lostpointercapture", (event) => endDrag(event, false));

    canvas.addEventListener("keydown", (event) => {
      if (!geometry?.points.length) return;
      if (event.key === "Escape") {
        event.preventDefault();
        reset();
        return;
      }
      const last = geometry.points.length - 1;
      const current = selectedIndex();
      let index;
      switch (event.key) {
        case "Home":
          index = 0;
          break;
        case "End":
          index = last;
          break;
        case "ArrowLeft":
          index = current < 0 ? last : Math.max(0, current - 1);
          break;
        case "ArrowRight":
          index = current < 0 ? 0 : Math.min(last, current + 1);
          break;
        default:
          return;
      }
      event.preventDefault();
      hoverDate = null;
      pinnedDate = geometry.points[index].date;
      scheduleRedraw();
    });

    return { update, paint, reset };
  }

  window.RelationsChartPointer = Object.freeze({ attach });
})();
