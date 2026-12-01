let activeResolve: ((confirmed: boolean) => void) | null = null;
let bound = false;

function getDialog(): HTMLDialogElement | null {
  return document.getElementById("confirm-dialog") as HTMLDialogElement | null;
}

function finish(confirmed: boolean): void {
  const resolve = activeResolve;
  activeResolve = null;
  getDialog()?.close();
  resolve?.(confirmed);
}

function bind(): void {
  if (bound) return;
  const dialog = getDialog();
  if (!dialog) return;
  bound = true;

  dialog
    .querySelector<HTMLElement>("[data-confirm-ok]")
    ?.addEventListener("click", () => finish(true));
  dialog
    .querySelector<HTMLElement>("[data-confirm-cancel]")
    ?.addEventListener("click", () => finish(false));
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    finish(false);
  });
  dialog.addEventListener("close", () => {
    if (activeResolve) finish(false);
  });
}

function ensureDialog(): HTMLDialogElement {
  const existing = getDialog();
  if (existing) return existing;

  const dialog = document.createElement("dialog");
  dialog.id = "confirm-dialog";
  dialog.className = "modal modal-bottom sm:modal-middle";
  dialog.innerHTML = `
    <div class="modal-box w-11/12 max-w-sm">
      <h3 class="text-base-content mb-3 flex items-center gap-2 text-lg font-bold">
        Confirmar acción
      </h3>
      <p id="confirm-dialog-message" class="text-base-content/80 text-sm leading-relaxed"></p>
      <div class="modal-action mt-4 flex justify-end gap-2">
        <button type="button" class="btn btn-ghost btn-sm" data-confirm-cancel>Cancelar</button>
        <button type="button" class="btn btn-error btn-sm" data-confirm-ok>Confirmar</button>
      </div>
    </div>
    <form method="dialog" class="modal-backdrop">
      <button class="h-full w-full p-0"><span class="sr-only">Cerrar</span></button>
    </form>
  `;
  document.body.appendChild(dialog);
  return dialog;
}

/**
 * Abre el diálogo de confirmación compartido y resuelve true/false.
 * Si la página no renderizó ConfirmDialog, monta una instancia mínima.
 */
export function showConfirmDialog(message: string): Promise<boolean> {
  const dialog = ensureDialog();
  bind();

  const messageEl = dialog.querySelector<HTMLElement>(
    "#confirm-dialog-message",
  );
  if (messageEl) messageEl.textContent = message;

  if (dialog.open) dialog.close();
  dialog.showModal();

  return new Promise<boolean>((resolve) => {
    activeResolve = resolve;
  });
}
