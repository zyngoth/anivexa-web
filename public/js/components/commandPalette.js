import { h } from '../utils.js';
import { toast } from './toast.js';

const FAILURE_MESSAGE = 'Command failed. Try again.';
let paletteCount = 0;

function asText(value) {
  return value == null ? '' : String(value);
}

function normalizeCommands(commands) {
  if (!Array.isArray(commands)) return [];
  return commands.filter(Boolean).map((entry, index) => {
    const command = typeof entry === 'object' ? entry : {};
    const keywords = Array.isArray(command.keywords)
      ? command.keywords
      : command.keywords == null ? [] : [command.keywords];
    return {
      id: asText(command.id ?? `command-${index}`),
      label: asText(command.label),
      hint: asText(command.hint),
      group: asText(command.group),
      keywords: keywords.filter((word) => word != null && word !== '').map(asText),
      icon: command.icon ?? null,
      run: typeof command.run === 'function' ? command.run : null,
    };
  });
}

function searchText(command) {
  return [command.label, command.group, ...command.keywords]
    .map((part) => asText(part).toLowerCase())
    .join(' ')
    .trim();
}

/**
 * Global command palette. The native <dialog> owns focus containment, the
 * backdrop and Escape; this component only manages filtering and activation.
 */
export function mountCommandPalette(options = {}) {
  const settings = options && typeof options === 'object' ? options : {};
  const baseId = `command-palette-${++paletteCount}`;
  const titleId = `${baseId}-title`;
  const inputId = `${baseId}-search`;
  const listId = `${baseId}-results`;
  const onOpen = typeof settings.onOpen === 'function' ? settings.onOpen : null;
  const onClose = typeof settings.onClose === 'function' ? settings.onClose : null;

  let available = normalizeCommands(settings.commands);
  let matches = [];
  let optionNodes = [];
  let activeIndex = -1;
  let wasOpen = false;
  let destroyed = false;

  function syncActiveDescendant() {
    const active = optionNodes[activeIndex];
    if (active) input.setAttribute('aria-activedescendant', active.id);
    else input.removeAttribute('aria-activedescendant');
  }

  function setActive(index) {
    if (!matches.length) return;
    const next = ((index % matches.length) + matches.length) % matches.length;
    if (next === activeIndex) return;

    const previous = optionNodes[activeIndex];
    if (previous) {
      previous.classList.remove('is-active');
      previous.setAttribute('aria-selected', 'false');
    }

    activeIndex = next;
    const current = optionNodes[activeIndex];
    if (!current) return;
    current.classList.add('is-active');
    current.setAttribute('aria-selected', 'true');
    syncActiveDescendant();
    if (typeof current.scrollIntoView === 'function') {
      current.scrollIntoView({ block: 'nearest' });
    }
  }

  function render() {
    const term = input.value.trim().toLowerCase();
    matches = term
      ? available.filter((command) => searchText(command).includes(term))
      : available.slice();
    activeIndex = matches.length ? 0 : -1;

    optionNodes = matches.map((command, index) => {
      const icon = command.icon == null || command.icon === '' ? null : h('span', {
        class: 'command-palette__icon',
        'aria-hidden': 'true',
      }, typeof Node !== 'undefined' && command.icon instanceof Node
        ? command.icon
        : asText(command.icon));
      const meta = h('span', { class: 'command-palette__meta' },
        h('span', { class: 'command-palette__label' }, command.label),
        command.group ? h('span', { class: 'command-palette__group' }, command.group) : null,
      );
      const option = h('li', {
        id: `${listId}-option-${index}`,
        class: 'command-palette__option',
        role: 'option',
        'aria-selected': index === activeIndex ? 'true' : 'false',
        onClick: (event) => {
          event.preventDefault();
          activate(command);
        },
        onMouseenter: () => setActive(index),
      },
        icon,
        meta,
        command.hint ? h('span', { class: 'command-palette__hint' }, command.hint) : null,
      );
      if (index === activeIndex) option.classList.add('is-active');
      return option;
    });

    if (!optionNodes.length) {
      results.replaceChildren(h('li', {
        class: 'command-palette__empty',
        role: 'presentation',
      }, 'No matching commands'));
      input.removeAttribute('aria-activedescendant');
      return;
    }

    results.replaceChildren(...optionNodes);
    syncActiveDescendant();
  }

  function activate(command) {
    if (!command || !command.run) return;
    close();
    try {
      // Close first: the command may navigate, replace the view, or reject.
      Promise.resolve(command.run()).catch(() => {
        toast(FAILURE_MESSAGE, { type: 'error' });
      });
    } catch {
      toast(FAILURE_MESSAGE, { type: 'error' });
    }
  }

  function focusInput() {
    try {
      input.focus({ preventScroll: true });
    } catch {
      input.focus();
    }
    input.select();
  }

  function open() {
    if (destroyed) return;
    if (dialog.open) {
      focusInput();
      return;
    }
    wasOpen = true;
    dialog.showModal();
    focusInput();
    if (onOpen) onOpen();
  }

  function close() {
    if (!dialog.open) return;
    dialog.returnValue = '';
    dialog.close();
  }

  function handleClose() {
    dialog.returnValue = '';
    if (!wasOpen) return;
    wasOpen = false;
    if (!destroyed && onClose) onClose();
  }

  function onInputKeydown(event) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive(activeIndex + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(activeIndex - 1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const command = matches[activeIndex];
      if (command) activate(command);
    }
    // Esc and Tab are intentionally left to the browser/native dialog.
  }

  function onGlobalKeydown(event) {
    if (!(event.metaKey || event.ctrlKey) || !event.shiftKey) return;
    if (String(event.key || '').toLowerCase() !== 'k') return;
    event.preventDefault();
    event.stopPropagation();
    open();
  }

  function update(nextCommands = []) {
    if (destroyed) return;
    available = normalizeCommands(nextCommands);
    render();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    document.removeEventListener('keydown', onGlobalKeydown, true);
    input.removeEventListener('input', render);
    input.removeEventListener('keydown', onInputKeydown);
    dialog.removeEventListener('close', handleClose);
    if (lightDismiss) {
      dialog.removeEventListener('pointerdown', lightDismiss.onPointerDown);
      dialog.removeEventListener('pointerup', lightDismiss.onPointerUp);
    }
    if (dialog.open) dialog.close();
    dialog.remove();
  }

  const input = h('input', {
    id: inputId,
    class: 'command-palette__input',
    type: 'search',
    autocomplete: 'off',
    autofocus: true,
    role: 'combobox',
    'aria-label': 'Search commands',
    'aria-autocomplete': 'list',
    'aria-controls': listId,
    'aria-expanded': 'true',
    placeholder: 'Search commands',
    onInput: render,
    onKeydown: onInputKeydown,
  });

  const results = h('ul', {
    id: listId,
    class: 'command-palette__results',
    role: 'listbox',
    'aria-label': 'Commands',
  });

  const header = h('div', { class: 'command-palette__header' },
    h('h1', { id: titleId, class: 'command-palette__title' }, 'Command palette'),
    h('button', {
      type: 'button',
      class: 'command-palette__close',
      'aria-label': 'Close command palette',
      onClick: close,
    }, h('span', { 'aria-hidden': 'true' }, '×')),
  );

  const footer = h('footer', { class: 'command-palette__footer' },
    h('span', { class: 'command-palette__hint' }, h('kbd', {}, '↑'), h('kbd', {}, '↓'), 'Navigate'),
    h('span', { class: 'command-palette__hint' }, h('kbd', {}, 'Enter'), 'Run'),
    h('span', { class: 'command-palette__hint' }, h('kbd', {}, 'Esc'), 'Close'),
  );

  const dialog = h('dialog', {
    class: 'command-palette',
    closedby: 'any',
    'aria-labelledby': titleId,
    onClose: handleClose,
  },
    header,
    h('div', { class: 'command-palette__search' }, input),
    results,
    footer,
  );

  dialog.returnValue = '';

  // closedby is progressive enhancement: without it, Esc and the close button
  // still work, so supply backdrop dismissal in engines that lack the property.
  let lightDismiss = null;
  if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
    const isOutside = (event) => {
      const rect = dialog.getBoundingClientRect();
      return event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom;
    };
    let pressedOutside = false;
    const onPointerDown = (event) => { pressedOutside = isOutside(event); };
    const onPointerUp = (event) => {
      if (pressedOutside && isOutside(event)) close();
      pressedOutside = false;
    };
    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    lightDismiss = { onPointerDown, onPointerUp };
  }

  document.body.appendChild(dialog);
  document.addEventListener('keydown', onGlobalKeydown, true);
  render();

  return { open, close, update, destroy };
}
