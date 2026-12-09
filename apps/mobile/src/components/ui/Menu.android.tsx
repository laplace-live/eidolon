import {
  Text as ComposeText,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuPopup,
  Spacer,
} from "@expo/ui/jetpack-compose";
import { height, semantics } from "@expo/ui/jetpack-compose/modifiers";
import { Fragment } from "react";
import { alpha } from "~/const/colors";
import { useColors } from "~/hooks/useColors";
import { Glyph } from "./Glyph";
import type { HeaderAction } from "./Header.types";

/**
 * Material 3 Expressive's menu, for inside a Host: it opens beside its parent, so a Box holds it
 * with what opens it. What deletes sits apart, last.
 */
export function Menu({
  actions,
  open,
  onClose,
}: {
  actions: readonly HeaderAction[];
  open: boolean;
  onClose(): void;
}) {
  const colors = useColors();
  const groups = [
    actions.filter((action) => !action.destructive),
    actions.filter((action) => action.destructive),
  ].filter((group) => group.length > 0);
  return (
    <DropdownMenuPopup expanded={open} onDismissRequest={onClose}>
      {groups.map((group, at) => (
        <Fragment key={group[0]?.label}>
          {at > 0 ? <Spacer modifiers={[height(2)]} /> : null}
          <DropdownMenuGroup
            shapes={{ index: at, count: groups.length }}
            containerColor={colors.surfaceContainer}
          >
            {group.map((action, index) => (
              <DropdownMenuItem
                key={action.label}
                enabled={!action.disabled}
                shape={{ index, count: group.length }}
                elementColors={{
                  textColor: action.destructive ? colors.error : colors.onSurface,
                  leadingIconColor: action.destructive ? colors.error : colors.onSurfaceVariant,
                  disabledTextColor: alpha(colors.onSurface, 0.38),
                  disabledLeadingIconColor: alpha(colors.onSurface, 0.38),
                }}
                onClick={() => {
                  onClose();
                  action.onPress();
                }}
                modifiers={[semantics({ contentDescription: action.label })]}
              >
                <DropdownMenuItem.LeadingIcon>
                  <Glyph name={action.icon} />
                </DropdownMenuItem.LeadingIcon>
                <DropdownMenuItem.Text>
                  <ComposeText style={{ typography: "bodyLarge" }}>{action.label}</ComposeText>
                </DropdownMenuItem.Text>
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        </Fragment>
      ))}
    </DropdownMenuPopup>
  );
}
