import {useEffect, useRef, useState, type KeyboardEvent} from 'react';

export function useInlineCreateForm() {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const wasOpen = useRef(false);
  const submitting = useRef(false);
  const composing = useRef(false);

  useEffect(() => {
    if (open) titleRef.current?.focus();
    else {
      composing.current = false;
      if (wasOpen.current) triggerRef.current?.focus();
    }
    wasOpen.current = open;
  }, [open]);

  function cancel(): void {
    if (!submitting.current) setOpen(false);
  }

  function toggle(): void {
    if (submitting.current) return;
    setError('');
    setOpen(current => !current);
  }

  async function submit(create: () => Promise<void>): Promise<void> {
    if (submitting.current || composing.current) return;
    submitting.current = true;
    setPending(true);
    setError('');
    try {
      await create();
      setOpen(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      titleRef.current?.focus();
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLFormElement>): void {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
      return;
    if (composing.current) {
      if (event.key === 'Enter') event.preventDefault();
      return;
    }
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  }

  function onCompositionStart(): void {
    composing.current = true;
  }

  function onCompositionEnd(): void {
    composing.current = false;
  }

  return {
    open,
    pending,
    error,
    triggerRef,
    titleRef,
    cancel,
    toggle,
    submit,
    onKeyDown,
    onCompositionStart,
    onCompositionEnd,
  };
}
