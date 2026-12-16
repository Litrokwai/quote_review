(() => {
  "use strict";

  function append(parent, tag, className, text = "") {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    parent.appendChild(node);
    return node;
  }

  function normalize(value) {
    return value.normalize("NFKC").toLowerCase().trim();
  }

  function attach({ input, items, getExcludedCode, onSelect }) {
    const wrapper = input.closest(".relations-combobox");
    const byCode = new Map(items.map((item) => [item.code, item]));
    const indexed = items.map((item) => ({
      item,
      search: normalize(item.name + " " + item.code)
    }));
    const caret = append(wrapper, "button", "relations-combobox-caret");
    const popup = append(wrapper, "div", "relations-combobox-popup");
    const list = append(popup, "div", "relations-combobox-list");
    const empty = append(popup, "p", "relations-combobox-empty", "没有匹配的结果");
    const nativePopover = typeof popup.showPopover === "function";
    const listId = input.id + "-listbox";
    let selected = "";
    let matches = [];
    let highlighted = -1;
    let opened = false;
    let composing = false;

    caret.type = "button";
    caret.tabIndex = -1;
    caret.setAttribute("aria-label", "展开选项");
    caret.setAttribute("aria-controls", listId);
    caret.setAttribute("aria-expanded", "false");
    list.id = listId;
    list.setAttribute("role", "listbox");
    const label = input.getAttribute("aria-label") || input.labels?.[0]?.textContent.trim();
    list.setAttribute("aria-label", label || "匹配选项");
    empty.setAttribute("role", "status");
    popup.hidden = true;
    if (nativePopover) popup.setAttribute("popover", "manual");
    input.removeAttribute("list");
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-haspopup", "listbox");
    input.setAttribute("aria-controls", listId);
    input.setAttribute("aria-expanded", "false");
    input.setAttribute("autocomplete", "off");

    function selectionLabel() {
      const item = byCode.get(selected);
      return item ? item.label || item.name + " · " + item.code : "";
    }

    function close() {
      if (opened && nativePopover) popup.hidePopover();
      opened = false;
      popup.hidden = true;
      input.setAttribute("aria-expanded", "false");
      caret.setAttribute("aria-expanded", "false");
      caret.setAttribute("aria-label", "展开选项");
      input.removeAttribute("aria-activedescendant");
      highlighted = -1;
      input.value = selectionLabel();
    }

    function place() {
      if (!opened) return;
      const box = wrapper.getBoundingClientRect();
      const viewport = window.visualViewport;
      const leftEdge = (viewport?.offsetLeft || 0) + 8;
      const topEdge = (viewport?.offsetTop || 0) + 8;
      const rightEdge = (viewport?.offsetLeft || 0) + (viewport?.width || window.innerWidth) - 8;
      const bottomEdge = (viewport?.offsetTop || 0) + (viewport?.height || window.innerHeight) - 8;
      if (!box.width || box.bottom < topEdge || box.top > bottomEdge) {
        close();
        return;
      }
      const width = Math.min(Math.max(box.width, 230), rightEdge - leftEdge);
      const below = Math.max(0, bottomEdge - box.bottom - 5);
      const above = Math.max(0, box.top - topEdge - 5);
      const showBelow = below >= 190 || below >= above;
      popup.style.left = Math.max(leftEdge, Math.min(box.left, rightEdge - width)) + "px";
      popup.style.width = width + "px";
      popup.style.maxHeight = Math.min(310, showBelow ? below : above) + "px";
      popup.style.top = showBelow ? box.bottom + 5 + "px" : "auto";
      popup.style.bottom = showBelow ? "auto" : window.innerHeight - box.top + 5 + "px";
    }

    function highlight(index) {
      if (highlighted >= 0) list.children[highlighted]?.classList.remove("is-active");
      highlighted = index;
      const node = list.children[index];
      if (!node) {
        input.removeAttribute("aria-activedescendant");
        return;
      }
      node.classList.add("is-active");
      input.setAttribute("aria-activedescendant", node.id);
      const top = node.offsetTop;
      const bottom = top + node.offsetHeight;
      if (top < popup.scrollTop) popup.scrollTop = top;
      else if (bottom > popup.scrollTop + popup.clientHeight) {
        popup.scrollTop = bottom - popup.clientHeight;
      }
    }

    function render(query) {
      const terms = normalize(query).split(/[\s·]+/).filter(Boolean);
      const excluded = getExcludedCode?.();
      matches = indexed.filter(({ item, search }) =>
        item.code !== excluded && terms.every((term) => search.includes(term))
      ).map(({ item }) => item);
      const fragment = document.createDocumentFragment();
      for (const [index, item] of matches.entries()) {
        const option = append(fragment, "div", "relations-combobox-option");
        option.id = listId + "-" + index;
        option.dataset.option = String(index);
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", String(item.code === selected));
        append(option, "span", "relations-combobox-name", item.name);
        append(option, "span", "relations-combobox-code", item.code);
        append(option, "span", "relations-combobox-check", item.code === selected ? "✓" : "")
          .setAttribute("aria-hidden", "true");
      }
      list.replaceChildren(fragment);
      empty.hidden = Boolean(matches.length);
      popup.scrollTop = 0;
      highlighted = -1;
      const current = matches.findIndex((item) => item.code === selected);
      highlight(matches.length ? Math.max(0, current) : -1);
    }

    function open(query = "") {
      if (input.disabled) return;
      if (!opened) {
        opened = true;
        popup.hidden = false;
        if (nativePopover) popup.showPopover();
        input.setAttribute("aria-expanded", "true");
        caret.setAttribute("aria-expanded", "true");
        caret.setAttribute("aria-label", "收起选项");
      }
      place();
      if (opened) render(query);
    }

    function choose(index) {
      const item = matches[index];
      if (!item) return;
      selected = item.code;
      close();
      onSelect(selected);
      input.select();
    }

    input.addEventListener("focus", () => {
      input.select();
      open();
    });
    input.addEventListener("click", () => {
      if (!opened) open();
      if (!composing && input.value === selectionLabel()) input.select();
    });
    input.addEventListener("compositionstart", () => { composing = true; });
    input.addEventListener("compositionend", () => {
      composing = false;
      open(input.value);
    });
    input.addEventListener("input", (event) => {
      if (!composing && !event.isComposing) open(input.value);
    });
    input.addEventListener("keydown", (event) => {
      if (composing || event.isComposing) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (!opened) open();
        else if (matches.length) {
          const offset = event.key === "ArrowDown" ? 1 : -1;
          highlight((highlighted + offset + matches.length) % matches.length);
        }
      } else if (event.key === "Enter" && opened) {
        event.preventDefault();
        choose(highlighted);
      } else if (event.key === "Escape" && opened) {
        event.preventDefault();
        close();
        input.select();
      }
    });
    caret.addEventListener("mousedown", (event) => event.preventDefault());
    caret.addEventListener("click", () => {
      if (opened) close();
      else {
        input.focus();
        if (!opened) open();
        input.select();
      }
    });
    list.addEventListener("mousedown", (event) => event.preventDefault());
    list.addEventListener("click", (event) => {
      const option = event.target.closest("[data-option]");
      if (option) choose(Number(option.dataset.option));
    });
    wrapper.addEventListener("focusout", (event) => {
      if (opened && !wrapper.contains(event.relatedTarget)) close();
    });
    document.addEventListener("pointerdown", (event) => {
      if (opened && !wrapper.contains(event.target)) close();
    });
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, { capture: true, passive: true });
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);

    return {
      setSelected(code) {
        selected = byCode.has(code) ? code : "";
        close();
      },
      setDisabled(disabled) {
        input.disabled = Boolean(disabled);
        caret.disabled = Boolean(disabled);
        if (disabled) close();
      }
    };
  }

  window.RelationsCombobox = Object.freeze({ attach });
})();
