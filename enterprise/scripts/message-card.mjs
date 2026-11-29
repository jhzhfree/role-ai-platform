// Generate a card for a configured sender. This utility does not send messages.
import { entryUrl, readEntry } from '../shared/entry.mjs';
const [channel, address, target = 'home'] = process.argv.slice(2);
if (!['feishu', 'wecom', 'url'].includes(channel) || !address) {
  throw Error(
    '用法: node scripts/message-card.mjs feishu|wecom|url 办理台地址 [home|intake|案件UUID]',
  );
}
const destination =
  target === 'intake'
    ? { view: 'intake' }
    : target === 'home'
      ? {}
      : { case: target };
if (
  destination.case &&
  !readEntry(new URLSearchParams(destination).toString()).case
)
  throw Error('案件编号无效');
const url = entryUrl(address, destination);
const label = destination.case
  ? '查看案件'
  : destination.view
    ? '发起需求'
    : '打开项目办理台';
if (channel === 'url') console.log(url);
else if (channel === 'wecom')
  console.log(
    JSON.stringify({
      msgtype: 'markdown',
      markdown: { content: '[' + label + '](' + url + ')' },
    }),
  );
else
  console.log(
    JSON.stringify({
      msg_type: 'interactive',
      card: {
        header: {
          template: 'blue',
          title: { tag: 'plain_text', content: '项目办理台' },
        },
        elements: [
          {
            tag: 'action',
            actions: [
              {
                tag: 'button',
                type: 'primary',
                text: { tag: 'plain_text', content: label },
                url,
              },
            ],
          },
        ],
      },
    }),
  );
