/*! @license
qrcode-generator 2.0.4
Copyright (c) 2009 Kazuhiko Arase
https://github.com/kazuhikoarase/qrcode-generator

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
import React, { useEffect, useRef, useState } from 'react';
import qrcode from 'qrcode-generator';
import { entryUrl, type Destination } from '../shared/entry.mjs';

export function MobileEntry({
  embedded,
  destination,
  onClose,
}: {
  embedded: boolean;
  destination: Destination;
  onClose: () => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [message, setMessage] = useState('');
  let link = '';
  try {
    const address =
      embedded && window.parent !== window
        ? window.parent.location.href
        : location.href;
    link = entryUrl(address, destination);
  } catch {
    /* Authentication and sharing require the configured web origin. */
  }
  const local =
    link &&
    ['localhost', '127.0.0.1', '[::1]'].includes(new URL(link).hostname);
  useEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    if (!canvas.current || !link || local) return;
    try {
      const qr = qrcode(0, 'M');
      qr.addData(link);
      qr.make();
      const count = qr.getModuleCount(),
        scale = 5,
        size = (count + 8) * scale;
      const node = canvas.current;
      node.width = node.height = size;
      const ctx = node.getContext('2d')!;
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = '#162e36';
      for (let y = 0; y < count; y++)
        for (let x = 0; x < count; x++)
          if (qr.isDark(y, x))
            ctx.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale);
    } catch {
      setMessage('二维码无法生成，可复制下方链接。');
    }
  }, [link, local]);
  return (
    <dialog
      ref={modal}
      onCancel={onClose}
      aria-labelledby="mobileTitle"
      className="mobileEntry"
    >
      <div className="sectionTitle">
        <h2 id="mobileTitle">在手机上办理</h2>
        <button onClick={onClose} className="secondary">
          关闭
        </button>
      </div>
      <p>
        {destination.case
          ? '扫码打开当前案件'
          : destination.issue || destination.view
            ? '扫码发起需求'
            : '扫码打开项目办理台'}
        ，使用自己的账号登录。
      </p>
      {link ? (
        <>
          {local ? (
            <p className="next">
              当前是本机地址。手机接入时请从手机可访问的企业 HTTPS
              域名打开办理台。
            </p>
          ) : (
            <canvas aria-label="办理入口二维码" ref={canvas} />
          )}
          <label>
            办理链接
            <input readOnly value={link} onFocus={(e) => e.target.select()} />
          </label>
          <div className="controls">
            <button
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(link);
                  setMessage('链接已复制');
                } catch {
                  setMessage('请选中上方链接并复制。');
                }
              }}
            >
              复制链接
            </button>
            {typeof navigator.share === 'function' && (
              <button
                className="secondary"
                onClick={async () => {
                  try {
                    await navigator.share({ title: '项目办理台', url: link });
                  } catch (e) {
                    if (!(e instanceof DOMException && e.name === 'AbortError'))
                      setMessage('请使用复制链接。');
                  }
                }}
              >
                系统分享
              </button>
            )}
          </div>
        </>
      ) : (
        <p>请通过企业 HTTPS 地址打开办理台。</p>
      )}
      <div role="status">{message}</div>
    </dialog>
  );
}
