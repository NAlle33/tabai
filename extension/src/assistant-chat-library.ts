import { node } from './module-views';
import { button, field, iconButton, type AssistantAction } from './assistant-controls';
import { chatFileTypes, renderChatFile, type AssistantChatFiles } from './assistant-chat-files';
import { assistantPrivacy } from './assistant-chat-settings';
import { ASSISTANT_DOCUMENT_CHARS, type AssistantDocument, type AssistantFile } from '../../shared/assistant-files';
import type { AssistantChatView } from '../../shared/assistant-chat';

const status = { uploading: 'Laddar upp', queued: 'Väntar på läsning', reading: 'Läser filen', ready: 'Klar', failed: 'Kunde inte läsa filen' };

/** Private, panel-only document picker. Inspection never attaches the document. */
export class AssistantChatLibrary {
  readonly dialog = node('dialog', '', 'assistant-document-library');
  private picker = node('input');
  private add = button('Lägg till dokument', () => this.picker.click(), 'quiet');
  private search: { wrapper: HTMLDivElement; input: HTMLInputElement };
  private list = node('div', '', 'assistant-rows');
  private notice = node('p', '', 'muted');
  private privacy = node('p', '', 'muted');
  private read = node('section', '', 'assistant-document-read');
  private view?: AssistantChatView;
  private key = '';
  private importing = false;
  private active?: AssistantDocument;

  constructor(namespace: string, private act: AssistantAction, private files: AssistantChatFiles) {
    this.search = field('Sök på filnamn', 'document-search', '', false, namespace);
    this.dialog.setAttribute('aria-label', 'Dokumentbibliotek');
    const head = node('div', '', 'assistant-document-head');
    head.append(node('h3', 'Dokumentbibliotek'), iconButton('close', 'Stäng dokumentbiblioteket', () => this.dialog.close()));
    this.dialog.addEventListener('close', () => {
      this.active = undefined; this.read.replaceChildren(); this.search.input.value = ''; this.key = '';
      if (!this.importing) this.notice.textContent = '';
    });
    this.notice.setAttribute('role', 'status');
    this.picker.type = 'file'; this.picker.accept = chatFileTypes; this.picker.hidden = true;
    this.picker.onchange = () => {
      const file = this.picker.files?.[0]; this.picker.value = '';
      if (file && !this.importing) void this.upload(file);
    };
    this.search.input.type = 'search'; this.search.input.maxLength = 255;
    this.search.input.oninput = () => this.render();
    this.dialog.append(head, node('p', 'Dokumenten sparas på datorn tills du tar bort dem. Bibliotek och bilagor delar på 100 MB. Varje fil får vara högst 10 MB.', 'muted'),
      this.add, this.picker, this.notice, this.search.wrapper, this.privacy, this.read, this.list);
  }
  open() {
    this.dialog.showModal(); this.render(); this.search.input.focus();
  }
  update(view?: AssistantChatView) {
    this.view = view;
    if (!view?.library) { this.dialog.close(); return; }
    if (!this.dialog.open) return;
    if (this.active && !view.library.some(file => file.id === this.active!.id)) { this.active = undefined; this.read.replaceChildren(); }
    if (view.document) this.display(view.document);
    this.render();
  }
  private async upload(file: File) {
    this.importing = true; this.add.disabled = true; this.add.dataset.blocked = 'true';
    this.search.input.value = ''; this.notice.textContent = 'Laddar upp dokumentet…'; this.render();
    try {
      await this.files.importDocument(file, received => { this.notice.textContent = `Laddar upp ${file.name} · ${Math.round(received / file.size * 100)} %`; });
      this.notice.textContent = 'Dokumentet har tagits emot. Lässtatus visas i listan.';
    } catch (error) { this.notice.textContent = error instanceof Error ? error.message : 'Uppladdningen avbröts.'; }
    finally { this.importing = false; this.add.disabled = false; this.add.dataset.blocked = 'false'; }
  }
  private render() {
    const view = this.view;
    if (!view?.library) return;
    const query = this.search.input.value.trim().normalize('NFC').toLocaleLowerCase('sv-SE');
    const key = JSON.stringify([view.library, query, view.fileError, view.id, view.model, view.title, view.fileDrafts?.length]);
    if (this.key === key) return;
    this.key = key; this.list.replaceChildren();
    this.privacy.textContent = `Bifoga skapar en kopia i ”${view.title ?? 'aktuellt samtal'}”. När du skickar meddelandet gäller följande. ${assistantPrivacy(view.model)}`;
    if (view.fileError) { this.list.append(node('p', view.fileError, 'module-error')); return; }
    const matches = view.library.filter(file => file.name.normalize('NFC').toLocaleLowerCase('sv-SE').includes(query));
    if (!matches.length) this.list.append(node('p', query ? 'Inget dokument matchar sökningen.' : 'Biblioteket är tomt. Lägg till PDF, Word, text eller bilder.', 'muted'));
    for (const file of matches) {
      const item = renderChatFile(file), actions = node('div', '', 'assistant-actions');
      item.className = 'assistant-document-row';
      if (file.status === 'ready') {
        item.append(node('p', `${(file.textChars ?? 0).toLocaleString('sv-SE')} tecken`, 'muted'));
        actions.append(button('Visa text', () => void this.inspect(file.id, 0), 'quiet'),
          button('Bifoga i chatten', () => void this.attach(file, view.id), 'quiet'));
      } else item.append(node('p', file.error ?? status[file.status], file.error ? 'module-error' : 'muted'));
      actions.append(button('Ta bort', () => void this.remove(file), 'quiet assistant-menu-danger'));
      item.append(actions); this.list.append(item);
    }
  }
  private async attach(file: AssistantFile, conversationId: string) {
    const blocked = this.files.blocked;
    if (blocked) { this.notice.textContent = blocked; return; }
    if (await this.act('correct', { action: 'chat-library-attach', conversationId, fileId: file.id })) this.dialog.close();
    else this.notice.textContent = 'Kontrollera bilagorna och det lediga utrymmet innan du försöker igen.';
  }
  private async remove(file: AssistantFile) {
    if (!window.confirm(`Ta bort ”${file.name}” från biblioteket? Kopior som redan bifogats i samtal finns kvar.`)) return;
    this.notice.textContent = await this.act('correct', { action: 'chat-library-remove', fileId: file.id })
      ? 'Dokumentet har tagits bort från biblioteket.' : 'Kontrollera att dokumentet togs bort.';
  }
  private async inspect(libraryDocument: string, offset: number) {
    this.notice.textContent = '';
    if (!await this.act('status', { libraryDocument, documentOffset: String(offset) })) this.notice.textContent = 'Texten kunde inte läsas säkert. Kontrollera dokumentet.';
  }
  private display(page: AssistantDocument) {
    const file = this.view?.library?.find(entry => entry.id === page.id);
    if (!file) return;
    this.active = page;
    const heading = node('h4', file.name), actions = node('div', '', 'assistant-actions');
    const end = page.offset + page.text.length;
    if (page.offset) actions.append(button('Föregående', () => void this.inspect(page.id, Math.max(0, page.offset - ASSISTANT_DOCUMENT_CHARS)), 'quiet'));
    if (end < page.total) actions.append(button('Nästa', () => void this.inspect(page.id, end), 'quiet'));
    actions.append(button('Dölj text', () => { this.read.replaceChildren(); this.active = undefined; this.search.input.focus(); }, 'quiet'));
    heading.tabIndex = -1;
    this.read.replaceChildren(heading, node('p', `Tecken ${page.offset + 1}–${end} av ${page.total}${file.ocr ? ' · Kontrollera OCR mot originalet' : ''}`, 'muted'),
      node('pre', page.text, 'assistant-file-preview'), actions);
    heading.focus();
  }
}
