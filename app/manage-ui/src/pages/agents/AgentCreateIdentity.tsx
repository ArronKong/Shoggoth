import { useEffect, useId, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { avatarPresetUrl, resizeToSquarePng } from "../../lib/avatar";
import type { useAvatarPresetLibrary } from "../../lib/useAvatarPresetLibrary";
import { IconImagePlus, IconUser } from "../chatIcons";
import s from "./AgentCreateModal.module.css";

export type CreateAvatar = { kind: "preset"; id: string } | { kind: "upload"; png: Blob };
export const CREATE_AVATAR_PRESET_COUNT = 10;

export default function AgentCreateIdentity({
  avatar,
  presets,
  onChange,
  onPreparing,
  locked,
  children,
}: {
  avatar: CreateAvatar | null;
  presets: ReturnType<typeof useAvatarPresetLibrary>;
  onChange(value: CreateAvatar): void;
  onPreparing(value: boolean): void;
  locked: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { library, shuffle, retry } = presets;
  const gallery = library && library !== "unavailable" ? library : null;
  const groupId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const mounted = useRef(false);
  const [uploadUrl, setUploadUrl] = useState("");
  const [invalidImage, setInvalidImage] = useState(false);
  const file = avatar?.kind === "upload" ? avatar.png : undefined;
  const preview = avatar?.kind === "preset" ? avatarPresetUrl(avatar.id) : file ? uploadUrl : "";

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setUploadUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  async function selectFile(event: ChangeEvent<HTMLInputElement>) {
    const source = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!source || locked) return;
    setInvalidImage(false);
    onPreparing(true);
    try {
      const png = await resizeToSquarePng(source);
      if (mounted.current) onChange({ kind: "upload", png });
    } catch {
      if (mounted.current) setInvalidImage(true);
    } finally {
      if (mounted.current) onPreparing(false);
    }
  }

  function choosePreset(id: string) {
    setInvalidImage(false);
    onChange({ kind: "preset", id });
  }

  return (
    <>
      <div className={s.identity}>
        <button
          type="button"
          className={s.portrait}
          aria-label={t("agents.uploadAvatar")}
          title={t("agents.uploadAvatar")}
          disabled={locked}
          onClick={() => fileInput.current?.click()}
        >
          {preview ? (
            <img className={s.portraitImage} src={preview} alt="" />
          ) : (
            <span className={s.placeholderPortrait} aria-hidden="true">
              <IconUser />
            </span>
          )}
          <span className={s.uploadIcon} aria-hidden="true">
            <IconImagePlus />
          </span>
        </button>
        <input ref={fileInput} type="file" accept="image/*" hidden onChange={selectFile} />
        {children}
      </div>
      <div className={s.avatarSection}>
        <div className={s.avatarHead}>
          <span id={groupId} className="field-label">
            {t("agents.avatar")}
          </span>
          {gallery && gallery.ids.length > gallery.batch.length && (
            <button type="button" disabled={locked} onClick={shuffle}>
              {t("chat.avatarPicker.shuffle")}
            </button>
          )}
        </div>
        {(library === null || !!gallery?.batch.length) && (
          <div className={s.avatarChoices} role="radiogroup" aria-labelledby={groupId}>
            {gallery?.batch.map((id, index) => (
              <label key={id} className={s.choice}>
                <input
                  type="radio"
                  name={groupId}
                  value={id}
                  disabled={locked}
                  checked={avatar?.kind === "preset" && avatar.id === id}
                  onChange={() => choosePreset(id)}
                  aria-label={t("chat.avatarPicker.option", { number: index + 1 })}
                />
                <span className={s.tile}>
                  <img src={avatarPresetUrl(id)} alt="" draggable={false} />
                </span>
              </label>
            ))}
            {library === null &&
              Array.from({ length: CREATE_AVATAR_PRESET_COUNT }, (_, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
                <span key={index} className={s.skeleton} />
              ))}
          </div>
        )}
        {gallery?.ids.length === 0 && (
          <div className={s.libraryError} role="status">
            {t("chat.avatarPicker.libraryEmpty")}
          </div>
        )}
        {library === "unavailable" && (
          <div className={s.libraryError} role="status">
            {t("chat.avatarPicker.libraryFailed")}{" "}
            <button type="button" onClick={retry} disabled={locked}>
              {t("common.retry")}
            </button>
          </div>
        )}
        {invalidImage && (
          <span className="field-error" role="alert">
            {t("chat.avatarPicker.imageFailed")}
          </span>
        )}
      </div>
    </>
  );
}
