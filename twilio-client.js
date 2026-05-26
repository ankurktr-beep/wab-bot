/**
 * Twilio WhatsApp Client
 * Wrapper around Twilio SDK for sending WhatsApp messages
 */
import dotenv from 'dotenv';
dotenv.config();
// (or import 'dotenv/config' if using ES modules)
import twilio from 'twilio';

export class TwilioWhatsAppClient {
  constructor(accountSid, authToken, fromNumber) {
    this.accountSid = accountSid;
    this.authToken = authToken;

    // Normalize and validate `fromNumber` (allow passing without whatsapp: prefix)
    let from = fromNumber;

    // If caller passed a string like 'whatsapp:undefined', treat as missing
    if (!from || String(from).includes('undefined')) {
      from = process.env.TWILIO_WHATSAPP_FROM || process.env.TWILIO_PHONE_NUMBER;
    }

    if (!from) {
      throw new Error('TWILIO_WHATSAPP_FROM or TWILIO_PHONE_NUMBER is not set. Provide WhatsApp sender number (e.g. +1415... ).');
    }

    if (!String(from).startsWith('whatsapp:')) from = `whatsapp:${from}`;

    this.fromNumber = from; // 'whatsapp:+1415523XXXX'
    this.client = twilio(accountSid, authToken);
  }

  /**
   * Send text message
   */
  async sendText(toPhone, text) {
    try {
      const message = await this.client.messages.create({
        body: text,
        from: this.fromNumber,
        to: `whatsapp:${toPhone}`
      });

      console.log(`[Twilio] Sent text to ${toPhone}: ${message.sid}`);
      return { success: true, messageSid: message.sid };
    } catch (error) {
      console.error(`[Twilio Error] Failed to send text to ${toPhone}:`, error.message);
      throw error;
    }
  }

  /**
   * Send message with buttons
   */
  async sendButtons(toPhone, bodyText, buttons) {
    try {
      // Twilio WhatsApp doesn't have native interactive buttons
      // We format as numbered options in text
      let messageBody = bodyText + '\n\n';
      buttons.forEach((btn, idx) => {
        messageBody += `${idx + 1}️⃣ ${btn.label}\n`;
      });
      messageBody += '\n_Reply with the number of your choice_';

      return this.sendText(toPhone, messageBody);
    } catch (error) {
      console.error(`[Twilio Error] Failed to send buttons:`, error.message);
      throw error;
    }
  }

  /**
   * Send list message (formatted as numbered options)
   */
  async sendList(toPhone, bodyText, sections) {
    try {
      let messageBody = bodyText + '\n\n';
      let optionCounter = 1;

      sections.forEach(section => {
        messageBody += `*${section.title}*\n`;
        section.rows.forEach(row => {
          messageBody += `${optionCounter}️⃣ ${row.title}`;
          if (row.description) {
            messageBody += ` - ${row.description}`;
          }
          messageBody += '\n';
          optionCounter++;
        });
        messageBody += '\n';
      });

      messageBody += '_Reply with the number of your choice_';

      return this.sendText(toPhone, messageBody);
    } catch (error) {
      console.error(`[Twilio Error] Failed to send list:`, error.message);
      throw error;
    }
  }

  /**
   * Send media message (image, document)
   */
  async sendMedia(toPhone, mediaUrl, caption = null) {
    try {
      let messageBody = caption || '';

      const message = await this.client.messages.create({
        body: messageBody,
        mediaUrl: [mediaUrl],
        from: this.fromNumber,
        to: `whatsapp:${toPhone}`
      });

      console.log(`[Twilio] Sent media to ${toPhone}: ${message.sid}`);
      return { success: true, messageSid: message.sid };
    } catch (error) {
      console.error(`[Twilio Error] Failed to send media:`, error.message);
      throw error;
    }
  }

  /**
   * Parse incoming Twilio webhook message
   */
  static parseIncomingMessage(formData) {
    return {
      messageId: formData.MessageSid,
      from: formData.From, // 'whatsapp:+91XXXXXXXXXX'
      to: formData.To,
      body: formData.Body,
      timestamp: formData.Timestamp,
      mediaUrl: formData.MediaUrl0 || null,
      mediaCount: formData.NumMedia || 0
    };
  }
}