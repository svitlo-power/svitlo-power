import { FC, useMemo } from "react";
import EditorView, { minimalSetup } from "@uiw/react-codemirror";
import { langs } from "@uiw/codemirror-extensions-langs";
import { autocompletion } from "@codemirror/autocomplete";
import { javascriptAutocomplete, jinja2Autocomplete } from "../../../utils";
import { MessageEdit } from "../../../schemas";
import { Control, Controller, UseFormTrigger } from "react-hook-form";
import { ErrorMessage } from "../../../components";

/** The fields a message template is made of. */
export type TemplateFieldName =
  | "templateMacros"
  | "messageTemplate"
  | "timeoutTemplate"
  | "shouldSendTemplate";

type ComponentProps = {
  name: TemplateFieldName;
  control: Control<MessageEdit>;
  trigger: UseFormTrigger<MessageEdit>;
  onChange?: (value: string) => void;
  /**
   * Whether the field is being authored as JavaScript.
   *
   * The Processing service renders these fields as JavaScript bodies, so a
   * migrated message — or a legacy one being rewritten — is edited with the
   * JavaScript language and its autocomplete. A legacy message left untouched
   * keeps the Jinja2 mode it was written in.
   */
  javascript: boolean;
};

export const TemplateEditor: FC<ComponentProps> = ({
  name,
  control,
  trigger,
  onChange,
  javascript,
}: ComponentProps) => {
  const extensions = useMemo(
    () => [
      minimalSetup(),
      javascript ? langs.js() : langs.jinja2(),
      langs.markdown(),
      autocompletion({
        override: [javascript ? javascriptAutocomplete : jinja2Autocomplete],
      }),
    ],
    [javascript],
  );

  return (
    <>
      <Controller<MessageEdit>
        control={control}
        name={name}
        render={({ field, fieldState: { error } }) => (
          <>
            <EditorView
              className={error ? "cm-error" : undefined}
              theme={"dark"}
              onChange={(value) => {
                field.onChange(value);
                trigger(name);
                onChange?.(value);
              }}
              ref={field.ref}
              value={(field.value as string) ?? ""}
              spellCheck={true}
              extensions={extensions}
            />
            {error && <ErrorMessage pt={"xs"} content={error?.message} />}
          </>
        )}
      />
    </>
  );
};
