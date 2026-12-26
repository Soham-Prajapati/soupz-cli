// Keep Kokoro and its models out of the npm package and the privileged page.
export const KokoroTTS = {
  from_pretrained(_, { progress_callback }) {
    return new Promise((resolve, reject) => {
      const frame = document.createElement('iframe');
      frame.hidden = true;
      frame.sandbox = 'allow-scripts';
      frame.src = '/tts.html';
      const { port1, port2 } = new MessageChannel();
      const fail = () => {
        clearTimeout(timer);
        frame.remove();
        reject(new Error('Speech model unavailable'));
      };
      const timer = setTimeout(fail, 120000);
      frame.onerror = fail;
      frame.onload = () => frame.contentWindow.postMessage(null, '*', [port2]);
      port1.onmessage = ({ data }) => {
        if (data.error) return fail();
        if (!data.ready) return progress_callback(data);
        clearTimeout(timer);
        resolve({
          generate(text, { voice }) {
            const channel = new MessageChannel();
            return new Promise((done, error) => {
              channel.port1.onmessage = ({ data }) => {
                channel.port1.close();
                if (data.error) error(new Error('Speech synthesis failed'));
                else done(data);
              };
              port1.postMessage({ text, voice }, [channel.port2]);
            });
          },
        });
      };
      document.body.appendChild(frame);
    });
  },
};
