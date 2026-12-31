// Quill as the app uses it, with its styles. It's large and needs a browser, so
// only import this in what is loaded with import().
import Quill, { Parchment } from "quill";
import "quill/dist/quill.core.css";
import "quill/dist/quill.snow.css";
import { modelQuote } from "src/services/entryConversation";

// Lets a line keep who wrote it, as <blockquote data-author="model">.
Quill.register(
  new Parchment.Attributor("author", "data-author", {
    scope: Parchment.Scope.BLOCK,
    whitelist: [modelQuote.author],
  }),
);

export default Quill;
