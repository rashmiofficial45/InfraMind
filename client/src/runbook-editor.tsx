import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import {
  Bold, Code, Eye, Italic, List, ListChecks, ListOrdered, Pencil, Quote,
} from 'lucide-react';
import { RichText } from './deferred-rich-text';
import { formatRunbookSelection, toggleRunbookTask } from './runbook-format';
import type { RunbookFormat } from './runbook-format';
import './runbook-editor.css';

const maxLength = 500_000;

const commandGroups = [
  [
    { format: 'title', label: 'Title' },
    { format: 'subtitle', label: 'Subtitle' },
    { format: 'heading', label: 'Heading' },
  ],
  [
    { format: 'bullet', label: 'Bulleted list', icon: List },
    { format: 'numbered', label: 'Numbered list', icon: ListOrdered },
    { format: 'checklist', label: 'Checklist', icon: ListChecks },
  ],
  [
    { format: 'bold', label: 'Bold', icon: Bold, shortcut: 'Control+B Meta+B' },
    { format: 'italic', label: 'Italic', icon: Italic, shortcut: 'Control+I Meta+I' },
    { format: 'code', label: 'Inline code', icon: Code },
    { format: 'quote', label: 'Quote', icon: Quote },
  ],
] satisfies { format: RunbookFormat; label: string; icon?: typeof Bold; shortcut?: string }[][];

type RunbookEditorProps = {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
};

export function RunbookEditor({ value, onChange, disabled }: RunbookEditorProps) {
  const id = useId();
  const [preview, setPreview] = useState(false);
  const [limitReached, setLimitReached] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const selection = useRef<{ start: number; end: number } | null>(null);
  const showPreview = preview && Boolean(value.trim());

  // Formatting changes character offsets. Restore the selection after React writes the new value
  // and before the browser paints the caret.
  useLayoutEffect(() => {
    if (selection.current && textarea.current) {
      textarea.current.setSelectionRange(selection.current.start, selection.current.end);
      selection.current = null;
    }
  }, [value]);

  function applyFormat(format: RunbookFormat) {
    const input = textarea.current;
    if (!input || disabled || showPreview) return;
    const edit = formatRunbookSelection(input.value, input.selectionStart, input.selectionEnd, format);
    input.focus();
    if (edit.value.length > maxLength) {
      setLimitReached(true);
      return;
    }
    setLimitReached(false);
    if (edit.value === input.value) {
      input.setSelectionRange(edit.start, edit.end);
      return;
    }
    selection.current = edit;
    onChange(edit.value);
  }

  function handleShortcut(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.nativeEvent.isComposing) return;
    const key = event.key.toLowerCase();
    if (key === 'b' || key === 'i') {
      event.preventDefault();
      applyFormat(key === 'b' ? 'bold' : 'italic');
    }
  }

  return <section className="runbook-editor" aria-label="Runbook editor">
    <div className="runbook-editor-heading">
      <label htmlFor={`${id}-text`}>Or paste text</label>
      <div className="runbook-editor-modes" role="group" aria-label="Runbook view">
        <button type="button" aria-pressed={!showPreview} aria-controls={`${id}-write`}
          onClick={() => setPreview(false)}><Pencil aria-hidden="true" /> Write</button>
        <button type="button" aria-pressed={showPreview} aria-controls={`${id}-preview`} disabled={!value.trim()}
          onClick={() => setPreview(true)}><Eye aria-hidden="true" /> Preview</button>
      </div>
    </div>
    <div className="runbook-editor-frame">
      <div hidden={showPreview} id={`${id}-write`}>
        <div className="runbook-editor-toolbar" role="group" aria-label="Runbook formatting">
          {commandGroups.map((group, groupIndex) => <div className="runbook-editor-tools" key={groupIndex}>
            {group.map(command => {
              const Icon = 'icon' in command ? command.icon : undefined;
              return <button type="button" key={command.format} disabled={disabled} aria-label={command.label}
                title={command.label} aria-keyshortcuts={'shortcut' in command ? command.shortcut : undefined}
                onMouseDown={event => event.preventDefault()} onClick={() => applyFormat(command.format)}>
                {Icon && <Icon aria-hidden="true" />}
                {groupIndex < 2 && command.label}
              </button>;
            })}
          </div>)}
        </div>
        <textarea id={`${id}-text`} name="text" value={value} ref={textarea} disabled={disabled}
          rows={8} maxLength={maxLength} aria-describedby={`${id}-help`} onKeyDown={handleShortcut}
          onChange={event => {
            setLimitReached(false);
            setPreview(false);
            onChange(event.target.value);
          }} placeholder="Write or paste a public or synthetic runbook…" />
      </div>
      <div hidden={!showPreview} id={`${id}-preview`} className="runbook-editor-preview" role="region" aria-label="Runbook preview">
        {showPreview && <RichText text={value} variant="document"
          onToggleTask={!disabled ? (line, checked) => onChange(toggleRunbookTask(value, line, checked)) : undefined} />}
      </div>
    </div>
    <small id={`${id}-help`}>Use the toolbar or type Markdown.</small>
    {limitReached && <small role="status">Runbooks can contain up to 500,000 characters.</small>}
  </section>;
}
