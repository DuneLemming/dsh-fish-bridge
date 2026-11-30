(() => {
  const ui = window.fishUI;
  const imageData = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, '')} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
  }

  function safeImage(value) {
    return typeof value === 'string' && imageData.test(value);
  }

  function signature(attachments) {
    return JSON.stringify(attachments.map(({ kind, name, bytes, mediaType, width, height }) =>
      [kind, name, bytes, mediaType, width, height]));
  }

  function createInfo(attachment) {
    const info = document.createElement('div');
    info.className = 'attachment-info';
    const name = document.createElement('span');
    name.className = 'attachment-name';
    name.textContent = attachment.name;
    const size = document.createElement('span');
    size.className = 'attachment-size';
    size.textContent = formatBytes(attachment.bytes);
    info.append(name, size);
    return info;
  }

  function createHistory(messageId, attachments, showNotice, preserveLayout) {
    const list = document.createElement('div');
    list.className = 'message-attachments';
    list.hidden = attachments.length === 0;
    const cards = attachments.map((attachment, index) => {
      const card = document.createElement('div');
      card.className = 'attachment-card';
      if (attachment.kind === 'image') {
        const preview = document.createElement('button');
        preview.type = 'button';
        preview.className = 'attachment-preview';
        preview.setAttribute('aria-label', `预览图片：${attachment.name}`);
        const hint = document.createElement('span');
        hint.textContent = '点击查看图片';
        const image = document.createElement('img');
        image.alt = attachment.name;
        image.loading = 'lazy';
        image.decoding = 'async';
        image.hidden = true;
        let loaded = false;
        let pending = false;
        preview.append(hint, image);
        preview.addEventListener('click', async () => {
          if (pending) return;
          if (loaded) {
            preserveLayout(() => { image.hidden = !image.hidden; hint.hidden = !image.hidden; });
            preview.setAttribute('aria-expanded', String(!image.hidden));
            return;
          }
          pending = true;
          preview.disabled = true;
          ui.setText(hint, '正在读取图片…');
          try {
            await ui.runAction(async () => {
              const result = await window.fish.previewAttachment(messageId, index);
              if (!result.ok) return result;
              if (!safeImage(result.data?.dataUrl)) return { ok: false, code: 'ATTACHMENT_INVALID' };
              // 固定预览区占位：解码完成后不会把正在阅读的消息顶走。
              preserveLayout(() => {
                image.src = result.data.dataUrl;
                image.hidden = false;
                hint.hidden = true;
              });
              loaded = true;
              preview.setAttribute('aria-expanded', 'true');
              return result;
            }, showNotice);
          } finally {
            pending = false;
            preview.disabled = false;
            ui.setText(hint, loaded ? '点击查看图片' : '点击重试图片');
          }
        });
        preview.setAttribute('aria-expanded', 'false');
        image.addEventListener('error', () => {
          loaded = false;
          preserveLayout(() => { image.hidden = true; hint.hidden = false; });
          preview.setAttribute('aria-expanded', 'false');
          ui.setText(hint, '点击重试图片');
          showNotice('ATTACHMENT_INVALID');
        });
        card.append(preview);
      }
      const footer = document.createElement('div');
      footer.className = 'attachment-footer';
      const save = document.createElement('button');
      save.type = 'button';
      save.className = 'attachment-action';
      save.textContent = '保存';
      save.setAttribute('aria-label', `保存附件：${attachment.name}`);
      let saving = false;
      save.addEventListener('click', async () => {
        if (saving) return;
        saving = true;
        save.disabled = true;
        try { await ui.runAction(() => window.fish.saveAttachment(messageId, index), showNotice); }
        finally { saving = false; save.disabled = false; }
      });
      footer.append(createInfo(attachment), save);
      card.append(footer);
      return card;
    });
    list.append(...cards);
    return { list, cards };
  }

  function createDraft(attachment, remove) {
    const card = document.createElement('div');
    card.className = 'draft-attachment';
    if (attachment.kind === 'image' && safeImage(attachment.previewUrl)) {
      const image = document.createElement('img');
      image.src = attachment.previewUrl;
      image.alt = '';
      card.append(image);
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'attachment-action attachment-remove';
    button.textContent = '移除';
    button.setAttribute('aria-label', `移除附件：${attachment.name}`);
    button.addEventListener('click', () => remove(attachment.id));
    card.append(createInfo(attachment), button);
    return { card, button };
  }

  window.fishAttachments = Object.freeze({ formatBytes, signature, createHistory, createDraft });
})();
