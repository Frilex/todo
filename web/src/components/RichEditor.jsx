import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import Highlight from '@tiptap/extension-highlight';
import { TaskList, TaskItem } from '@tiptap/extension-list';

export default function RichEditor({ value, onChange }) {
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        link: { openOnClick: false, autolink: true, defaultProtocol: 'https', HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' } },
      }),
      Highlight,
      TaskList,
      TaskItem.configure({ nested: true }),
      Placeholder.configure({ placeholder: 'Notizen, Links, Checklisten …' }),
    ],
    content: value || '',
    onUpdate: ({ editor }) => onChange(editor.isEmpty ? '' : editor.getHTML()),
  });


  const state = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      e
        ? {
            bold: e.isActive('bold'),
            italic: e.isActive('italic'),
            underline: e.isActive('underline'),
            strike: e.isActive('strike'),
            highlight: e.isActive('highlight'),
            h2: e.isActive('heading', { level: 2 }),
            h3: e.isActive('heading', { level: 3 }),
            bullet: e.isActive('bulletList'),
            ordered: e.isActive('orderedList'),
            task: e.isActive('taskList'),
            quote: e.isActive('blockquote'),
            code: e.isActive('codeBlock'),
            link: e.isActive('link'),
            canUndo: e.can().undo(),
            canRedo: e.can().redo(),
          }
        : {},
  });

  if (!editor) return null;
  const chain = () => editor.chain().focus();

  const setLink = () => {
    const prev = editor.getAttributes('link').href || '';
    const url = window.prompt('Link-Adresse (leer lassen zum Entfernen):', prev);
    if (url === null) return;
    if (!url.trim()) chain().extendMarkRange('link').unsetLink().run();
    else chain().extendMarkRange('link').setLink({ href: url.trim() }).run();
  };

  const B = ({ on, title, action, children, disabled }) => (
    <button
      type="button"
      className={on ? 'on' : ''}
      title={title}
      aria-label={title}
      aria-pressed={!!on}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={action}
    >
      {children}
    </button>
  );

  return (
    <div className="editor">
      <div className="editor-toolbar">
        <B on={state.bold} title="Fett" action={() => chain().toggleBold().run()}><b>B</b></B>
        <B on={state.italic} title="Kursiv" action={() => chain().toggleItalic().run()}><i>I</i></B>
        <B on={state.underline} title="Unterstrichen" action={() => chain().toggleUnderline().run()}><u>U</u></B>
        <B on={state.strike} title="Durchgestrichen" action={() => chain().toggleStrike().run()}><s>S</s></B>
        <B on={state.highlight} title="Markieren" action={() => chain().toggleHighlight().run()}><mark>M</mark></B>
        <span className="sep" />
        <B on={state.h2} title="Überschrift" action={() => chain().toggleHeading({ level: 2 }).run()}>H1</B>
        <B on={state.h3} title="Zwischenüberschrift" action={() => chain().toggleHeading({ level: 3 }).run()}>H2</B>
        <span className="sep" />
        <B on={state.bullet} title="Aufzählung" action={() => chain().toggleBulletList().run()}>•≡</B>
        <B on={state.ordered} title="Nummerierung" action={() => chain().toggleOrderedList().run()}>1.</B>
        <B on={state.task} title="Checkliste" action={() => chain().toggleTaskList().run()}>☑</B>
        <B on={state.quote} title="Zitat" action={() => chain().toggleBlockquote().run()}>❝</B>
        <B on={state.code} title="Code" action={() => chain().toggleCodeBlock().run()}>{'</>'}</B>
        <B on={state.link} title="Link" action={setLink}>🔗</B>
        <span className="sep" />
        <B title="Rückgängig" disabled={!state.canUndo} action={() => chain().undo().run()}>↶</B>
        <B title="Wiederholen" disabled={!state.canRedo} action={() => chain().redo().run()}>↷</B>
      </div>
      <EditorContent editor={editor} className="editor-content" />
    </div>
  );
}
