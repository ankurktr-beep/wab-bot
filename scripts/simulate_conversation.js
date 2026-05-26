import crypto from 'crypto';
import fetch from 'node-fetch';
import dotenv from 'dotenv';
dotenv.config();

const url = 'https://localhost:3000/webhook';

async function send(from, body, sid) {
  const params = { From: from, Body: body, MessageSid: sid };
  const data = url + Object.keys(params).sort().map(k => k + params[k]).join('');
  const sig = crypto.createHmac('sha1', process.env.TWILIO_AUTH_TOKEN || '').update(data).digest('base64');

  const resp = await fetch('http://localhost:3000/webhook', {
    method: 'POST',
    headers: {
      'X-Twilio-Signature': sig,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams(params).toString()
  });

  console.log('SENT ->', body);
  console.log('HTTP', resp.status);
  const text = await resp.text();
  console.log('RESP TEXT ->', text);
}

(async () => {
  try {
    await send('whatsapp:+14155562100', 'Hi, i want to make doc appointment', 'SM1');
    await new Promise(r => setTimeout(r, 400));
    await send('whatsapp:+14155562100', '26th evening anytime between 6 to 8pm', 'SM2');
    await new Promise(r => setTimeout(r, 400));
    await send('whatsapp:+14155562100', 'May 26, 7pm', 'SM3');
    await new Promise(r => setTimeout(r, 400));
    await send('whatsapp:+14155562100', 'Yes', 'SM4');
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();
