export const ROOT_CLASS = "live-builder-app";

export const STYLES = `
.${ROOT_CLASS} {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 8px;
  height: 100%;
  min-height: 360px;
  padding: 8px;
  color: var(--oh-foreground, #eef2f7);
  font: inherit;
  font-size: 13px;
}
.${ROOT_CLASS} *, .${ROOT_CLASS} *::before, .${ROOT_CLASS} *::after { box-sizing: border-box; }
.${ROOT_CLASS}--notice { align-items: center; justify-content: center; padding: 24px; text-align: center; }
.${ROOT_CLASS}__toolbar, .${ROOT_CLASS}__row, .${ROOT_CLASS}__url {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.${ROOT_CLASS}__url { flex: 1 1 240px; flex-wrap: nowrap; }
.${ROOT_CLASS}__request .${ROOT_CLASS}__row { flex-wrap: nowrap; align-items: flex-start; }
.${ROOT_CLASS}__input {
  flex: 1 1 auto;
  min-width: 0;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid var(--oh-border, #4b5468);
  background: var(--oh-color-base-secondary, #21252f);
  color: inherit;
  font: inherit;
  resize: vertical;
}
.${ROOT_CLASS}__button {
  height: 30px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--oh-border, #4b5468);
  background: var(--oh-color-base-secondary, #21252f);
  color: var(--oh-contrast, #fff);
  font: inherit;
  cursor: pointer;
  white-space: nowrap;
}
.${ROOT_CLASS}__button[aria-pressed="true"] { border-color: var(--oh-primary, #c9b974); }
.${ROOT_CLASS}__button--primary { background: var(--oh-primary, #c9b974); border-color: transparent; color: #0d0f11; }
.${ROOT_CLASS}__button:disabled { opacity: 0.5; cursor: default; }
.${ROOT_CLASS}__button:focus-visible, .${ROOT_CLASS}__input:focus-visible {
  outline: 2px solid var(--oh-focus, #fff);
  outline-offset: 2px;
}
.${ROOT_CLASS}__stage {
  flex: 1 1 auto;
  min-height: 200px;
  overflow: auto;
  border-radius: 8px;
  border: 1px solid var(--oh-border, #4b5468);
  background: #fff;
}
.${ROOT_CLASS}__stage iframe { display: block; height: 100%; margin: 0 auto; border: 0; background: #fff; }
.${ROOT_CLASS}__status, .${ROOT_CLASS}__error { margin: 0; min-height: 1em; color: var(--oh-muted, #a3b0c4); }
.${ROOT_CLASS}__error { color: var(--oh-danger, #e76a5e); }
.${ROOT_CLASS}__error:empty, .${ROOT_CLASS}__status:empty { display: none; }
.${ROOT_CLASS}__request { display: flex; flex-direction: column; gap: 6px; }
.${ROOT_CLASS}__picked { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--oh-muted, #a3b0c4); }
.${ROOT_CLASS}__page { max-width: 640px; padding: 32px 24px; line-height: 1.5; }
`;
