/**
 * Pointer drag for the board. iOS Safari does not implement HTML5 drag and
 * drop for touch, so this uses pointer events. Dragging only starts while the
 * board is in Arrange mode (`data-arrange="1"`):
 * - a still long-press (~500 ms) picks a card up
 * - moving more than ~10 px before that cancels the press so a sideways
 *   swipe scrolls the board instead of grabbing a card
 * - the board auto-scrolls when the pointer sits on either horizontal edge
 * - Escape or pointercancel puts the card back
 */

const LONG_MS = 500;
const SLOP = 10;

export function installDrag(onDrop) {
  let active = null;
  let suppressClick = false;

  document.addEventListener("pointerdown", onPointerDown);
  document.addEventListener("dragstart", (event) => {
    if (event.target.closest?.("[data-board]")) event.preventDefault();
  });
  document.addEventListener("contextmenu", (event) => {
    if (event.target.closest?.("[data-board]")) event.preventDefault();
  });
  document.addEventListener("touchmove", (event) => {
    if (active) event.preventDefault();
  }, { passive: false });
  document.addEventListener("click", (event) => {
    if (!suppressClick) return;
    const onToast = Boolean(event.target.closest?.("#toast"));
    suppressClick = false;
    if (onToast) return;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && active) {
      event.preventDefault();
      finish(false);
    }
  });

  function onPointerDown(event) {
    if (active) return;
    if (event.button != null && event.button !== 0) return;
    const card = event.target.closest?.("[data-item-id]");
    if (!card || !card.closest("[data-board][data-arrange='1']")) return;
    if (event.target.closest("[data-no-drag]")) return;

    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    let armed = true;
    let timer = 0;

    const disarm = () => {
      armed = false;
      clearTimeout(timer);
      card.classList.remove("is-arming");
      window.removeEventListener("pointermove", watchMove);
      window.removeEventListener("pointerup", watchUp);
      window.removeEventListener("pointercancel", watchUp);
    };

    const watchMove = (ev) => {
      if (!armed || ev.pointerId !== pointerId) return;
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > SLOP) disarm();
    };

    const watchUp = (ev) => {
      if (ev.pointerId !== pointerId) return;
      disarm();
    };

    card.classList.add("is-arming");
    timer = setTimeout(() => {
      if (!armed) return;
      disarm();
      begin(card, { pointerId, clientX: startX, clientY: startY }, startX, startY);
    }, LONG_MS);

    window.addEventListener("pointermove", watchMove);
    window.addEventListener("pointerup", watchUp);
    window.addEventListener("pointercancel", watchUp);
  }

  function begin(card, event, originX, originY) {
    if (active || !card.isConnected) return;
    const rect = card.getBoundingClientRect();
    const column = card.closest("[data-column]");
    const fromKey = column?.dataset.day || "ideas";
    const fromIndex = [...card.parentElement.querySelectorAll("article[data-item-id]")].indexOf(card);
    const ghost = card.cloneNode(true);
    ghost.classList.add("drag-ghost");
    ghost.setAttribute("aria-hidden", "true");
    try {
      ghost.inert = true;
    } catch {
      /* inert is optional */
    }
    ghost.removeAttribute("data-item-id");
    ghost.querySelectorAll("[data-item-id]").forEach((node) => node.removeAttribute("data-item-id"));
    ghost.style.width = `${rect.width}px`;
    document.body.appendChild(ghost);

    card.classList.remove("is-arming");
    card.classList.add("is-dragging", "is-lifted");
    const scroller = card.closest("[data-board-scroll]");
    scroller?.classList.add("is-dragging");
    document.body.dataset.dragging = "1";
    document.body.classList.add("is-board-dragging");
    document.documentElement.classList.add("is-board-dragging");
    suppressClick = true;

    active = {
      card,
      ghost,
      pointerId: event.pointerId,
      dx: originX - rect.left,
      dy: originY - rect.top,
      lastX: originX,
      lastY: originY,
      scroller,
      fromKey,
      fromIndex,
      drop: null,
      raf: 0,
    };

    try {
      card.setPointerCapture(event.pointerId);
    } catch {
      /* Synthetic and some iOS events cannot be captured; window listeners still run. */
    }

    const move = (ev) => {
      if (!active || ev.pointerId !== active.pointerId) return;
      active.lastX = ev.clientX;
      active.lastY = ev.clientY;
      positionGhost();
      placeMarker();
    };
    const up = (ev) => {
      if (!active) return;
      if (ev?.pointerId != null && ev.pointerId !== active.pointerId) return;
      const drop = active.drop;
      const sameSpot = drop && drop.key === active.fromKey && drop.index === active.fromIndex;
      finish(!sameSpot);
    };
    active.move = move;
    active.up = up;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    positionGhost();
    placeMarker();
    active.raf = requestAnimationFrame(loop);
  }

  function positionGhost() {
    active.ghost.style.left = `${active.lastX - active.dx}px`;
    active.ghost.style.top = `${active.lastY - active.dy}px`;
  }

  function loop() {
    if (!active) return;
    const scroller = active.scroller;
    let moved = false;
    if (scroller) {
      const rect = scroller.getBoundingClientRect();
      const margin = 56;
      let delta = 0;
      if (active.lastX < rect.left + margin) {
        delta = -Math.max(4, Math.ceil((margin - (active.lastX - rect.left)) / 3));
      } else if (active.lastX > rect.right - margin) {
        delta = Math.max(4, Math.ceil((margin - (rect.right - active.lastX)) / 3));
      }
      if (delta) {
        scroller.scrollLeft += delta;
        moved = true;
      }
    }
    const column = columnAt(active.lastX);
    const body = column?.querySelector("[data-column-body]");
    if (body) {
      const rect = body.getBoundingClientRect();
      const margin = 56;
      let delta = 0;
      if (active.lastY < rect.top + margin) {
        delta = -Math.max(4, Math.ceil((margin - (active.lastY - rect.top)) / 3));
      } else if (active.lastY > rect.bottom - margin) {
        delta = Math.max(4, Math.ceil((margin - (rect.bottom - active.lastY)) / 3));
      }
      if (delta) {
        body.scrollTop += delta;
        moved = true;
      }
    }
    if (moved) placeMarker();
    active.raf = requestAnimationFrame(loop);
  }

  function placeMarker() {
    document.querySelectorAll(".drop-line").forEach((node) => node.remove());
    document.querySelectorAll(".is-drop-target").forEach((node) => node.classList.remove("is-drop-target"));
    const column = columnAt(active.lastX);
    if (!column) {
      active.drop = null;
      return;
    }
    column.classList.add("is-drop-target");
    const body = column.querySelector("[data-column-body]");
    const cards = [...body.querySelectorAll("article[data-item-id]")].filter((card) => card !== active.card);
    let index = cards.length;
    let before = null;
    for (let i = 0; i < cards.length; i += 1) {
      const rect = cards[i].getBoundingClientRect();
      if (active.lastY < rect.top + rect.height / 2) {
        index = i;
        before = cards[i];
        break;
      }
    }
    const line = document.createElement("div");
    line.className = "drop-line";
    if (before) body.insertBefore(line, before);
    else body.appendChild(line);
    active.drop = { key: column.dataset.day || "ideas", day: column.dataset.day === "ideas" ? null : column.dataset.day, index };
  }

  function finish(commit) {
    if (!active) return;
    const drop = active.drop;
    const itemId = active.card.dataset.itemId;
    cancelAnimationFrame(active.raf);
    window.removeEventListener("pointermove", active.move);
    window.removeEventListener("pointerup", active.up);
    window.removeEventListener("pointercancel", active.up);
    active.ghost.remove();
    active.card.classList.remove("is-dragging", "is-lifted");
    active.scroller?.classList.remove("is-dragging");
    document.body.classList.remove("is-board-dragging");
    document.documentElement.classList.remove("is-board-dragging");
    document.querySelectorAll(".drop-line").forEach((node) => node.remove());
    document.querySelectorAll(".is-drop-target").forEach((node) => node.classList.remove("is-drop-target"));
    delete document.body.dataset.dragging;
    active = null;
    suppressClick = true;
    setTimeout(() => {
      suppressClick = false;
    }, 400);
    if (commit && drop) {
      Promise.resolve(onDrop({ itemId, day: drop.day, index: drop.index })).catch(() => {});
    }
  }
}

function columnAt(x) {
  const columns = [...document.querySelectorAll("[data-column]")];
  let nearest = null;
  let best = Infinity;
  for (const column of columns) {
    const rect = column.getBoundingClientRect();
    if (x >= rect.left && x <= rect.right) return column;
    const distance = x < rect.left ? rect.left - x : x - rect.right;
    if (distance < best) {
      best = distance;
      nearest = column;
    }
  }
  return nearest;
}
