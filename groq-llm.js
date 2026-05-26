export class GroqLLM {
  constructor(apiKey) {
    this.apiKey = apiKey;
    this.baseURL = 'https://api.groq.com/openai/v1/chat/completions';
    this.model = 'llama-3.1-8b-instant'; // Fast, multilingual
  }

  async detectLanguage(text) {
    const prompt = `Detect if the following text is Hindi or English. 
    
Text: "${text}"

Respond with just one word: "hi" for Hindi, "en" for English.`;

    const response = await this.callAPI(prompt);
    const language = response.toLowerCase().includes('hi') ? 'hi' : 'en';
    return language;
  }

  async detectIntent(text, language) {
    const normalizedText = text.toLowerCase();
    const hasCancel = /\b(cancel|cancelled|cancelling|cancela|रद्द|खत्म)\b/.test(normalizedText);
    const hasReschedule = /\b(reschedul|change|move|shift|reschedule|बदल|पुनर्निर्धारित|स्थानांतरित)\b/.test(normalizedText);
    const hasDateTime = /\b(\d{1,2}(st|nd|rd|th)?\b|tomorrow|today|next|morning|afternoon|evening|सुबह|दोपहर|शाम|मई|अगस्त|सितंबर|सितम्बर|जनवारी|जनवरी|फ़रवरी|फरवरी)\b/.test(normalizedText);

    if (hasCancel) return 'cancel';
    if (hasReschedule) return 'reschedule';
    if (hasDateTime) return 'book_appointment';

    const prompt = language === 'hi'
      ? `निम्न WhatsApp संदेश का उद्देश्य समझें। जवाब सिर्फ एक शब्द में दें: book_appointment, reschedule, cancel, या unknown।
यदि संदेश में केवल तारीख और समय है, या अपॉइंटमेंट पूछ रहा है, तो book_appointment चुनें।
अगर यह रद्द करने के लिए कहता है तो cancel चुनें।
अगर यह समय बदलने या फिर से तय करने के लिए कहता है तो reschedule चुनें।

संदेश: "${text}"`
      : `Determine the intent of this WhatsApp message. Respond with one word: book_appointment, reschedule, cancel, or unknown.
If the message contains a date/time and sounds like a new appointment request, choose book_appointment.
If it asks to cancel, choose cancel. If it asks to change/reschedule, choose reschedule.

Message: "${text}"`;

    const response = await this.callAPI(prompt);
    
    if (response.includes('book')) return 'book_appointment';
    if (response.includes('reschedule') || response.includes('change')) return 'reschedule';
    if (response.includes('cancel')) return 'cancel';
    return 'unknown';
  }

  async extractName(text, language) {
    const prompt = language === 'hi'
      ? `निम्न संदेश से व्यक्ति का नाम निकालें। यदि नाम नहीं मिला तो "UNKNOWN" लिखें।

संदेश: "${text}"`
      : `Extract the person's name from this message. If no name found, respond "UNKNOWN".

Message: "${text}"`;

    const response = await this.callAPI(prompt);
    return response !== 'UNKNOWN' ? response.trim() : null;
  }

  async generateSlotSummary(slots, language) {
    /**
     * Convert DB slots into human-readable summary for WhatsApp
     */
    const slotList = slots
      .map(s => `${s.time_start.substring(0, 5)}-${s.time_end.substring(0, 5)}`)
      .join(', ');

    const prompt = language === 'hi'
      ? `उपलब्ध समय स्लॉट को एक लाइन में सारांशित करें: ${slotList}`
      : `Summarize available time slots in one line: ${slotList}`;

    return this.callAPI(prompt);
  }

  async extractTimeFromText(text, language) {
    const prompt = language === 'hi'
      ? `निम्न संदेश से समय निकालें। HH:MM प्रारूप में जवाब दें (24-घंटा)।
यदि संदेश में केवल सुबह/दोपहर/शाम है तो वही शब्द वापस दें: "morning", "afternoon", "evening", "सुबह", "दोपहर", या "शाम"।
यदि सटीक समय मिला तो उसे HH:MM में दें।
यदि समय नहीं मिला, तो "UNKNOWN" लिखें।

संदेश: "${text}"`
      : `Extract the time from this message. Respond in HH:MM format (24-hour).
If the message uses morning/afternoon/evening, respond with "morning", "afternoon", or "evening" instead of a specific numeric time.
If a specific time is found, return it in HH:MM.
If no time found, respond "UNKNOWN". Be very literal with the number mentioned.

Message: "${text}"`;

    const response = await this.callAPI(prompt);
    return response !== 'UNKNOWN' ? response.trim() : null;
  }

  async extractDateFromText(text, language) {
    const prompt = language === 'hi'
      ? `निम्न संदेश से तिथि निकालें। YYYY-MM-DD प्रारूप में जवाब दें।
आज 2026-05-24 है। इसका उपयोग करके relative dates को resolve करें।
यदि तिथि नहीं मिली, तो "UNKNOWN" लिखें।

संदेश: "${text}"`
      : `Extract the date from this message. Respond in YYYY-MM-DD format.
Today is 2026-05-24. Use this to resolve relative dates like "tomorrow", "next Monday", "26 may".
If no date found, respond "UNKNOWN".

Message: "${text}"`;

    const response = await this.callAPI(prompt);
    return response !== 'UNKNOWN' ? response.trim() : null;
  }

  async generateNextQuestion(context, language) {
    const contextStr = JSON.stringify(context, null, 2);
    const prompt = language === 'hi'
      ? `वर्तमान बुकिंग संदर्भ को देखते हुए, एक छोटा सवाल पूछें (1-2 वाक्य)। अगर तिथि नहीं है तो तिथि माँगें। अगर समय नहीं है तो समय माँगें। अन्यथा पुष्टि के लिए कहें।

संदर्भ: ${contextStr}`
      : `Given the current booking context, ask a short natural follow-up question (1-2 sentences). If date is missing, ask for date. If time is missing, ask for time. Otherwise ask for confirmation.

Context: ${contextStr}`;

    return this.callAPI(prompt);
  }

  async shouldConfirmBooking(context, language) {
    const prompt = language === 'hi'
      ? `क्या हमारे पास बुकिंग के लिए पर्याप्त जानकारी है? तिथि और समय दोनों होने चाहिए। सिर्फ हाँ या नहीं से उत्तर दें।

डेटा: ${JSON.stringify(context)}`
      : `Do we have enough information to confirm the booking? We need both date and time. Reply only with yes or no.

Data: ${JSON.stringify(context)}`;

    const response = await this.callAPI(prompt);
    return /^yes|y|हाँ|ह/i.test(response.trim());
  }

  async generateConfirmationMessage(context, language) {
    const prompt = language === 'hi'
      ? `निम्न बुकिंग विवरण के लिए एक मित्रवत् पुष्टि संदेश बनाएं (1-2 वाक्य):

${JSON.stringify(context, null, 2)}`
      : `Create a friendly confirmation message (1-2 sentences) for the following booking details:

${JSON.stringify(context, null, 2)}`;

    return this.callAPI(prompt);
  }

  // Detect if time extraction is ambiguous (generic like "evening" vs specific like "16:00")
  async isAmbiguousTime(timeStr) {
    if (!timeStr || timeStr === 'UNKNOWN') return true;

    // Specific times in HH:MM format are not ambiguous
    const specificTimePattern = /^\d{1,2}:\d{2}$/;
    if (specificTimePattern.test(timeStr)) return false;

    // Generic terms like "morning", "afternoon", "evening" are ambiguous
    const ambiguousTerms = ['morning', 'afternoon', 'evening', 'सुबह', 'दोपहर', 'शाम'];
    return ambiguousTerms.some(term => timeStr.toLowerCase().includes(term));
  }

  // Map time period (morning/afternoon/evening) to hour range for slot filtering
  getHourRangeForTimePeriod(timeStr) {
    const lower = timeStr.toLowerCase();
    
    if (lower.includes('morning') || lower.includes('सुबह')) {
      return { start: 9, end: 12 }; // 09:00 - 11:59
    } else if (lower.includes('afternoon') || lower.includes('दोपहर')) {
      return { start: 12, end: 17 }; // 12:00 - 16:59
    } else if (lower.includes('evening') || lower.includes('शाम')) {
      return { start: 17, end: 20 }; // 17:00 - 19:59
    }
    
    return { start: 9, end: 20 }; // Default: full day
  }

  async callAPI(prompt) {
    const response = await fetch(this.baseURL, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: this.model,
        messages: [
          {
            role: 'user',
            content: prompt
          }
        ],
        max_tokens: 100,
        temperature: 0.3 // Low temperature for deterministic responses
      })
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(`Groq API error: ${error.error.message}`);
    }

    const data = await response.json();
    return data.choices[0].message.content.trim();
  }
}