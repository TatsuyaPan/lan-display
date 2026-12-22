package io.github.tatsuyapan.landisplay;

import android.app.AlertDialog;
import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.Rect;
import android.graphics.drawable.InsetDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.Switch;

final class Actions {
    enum Style { PRIMARY, SECONDARY, SOURCE, DANGER, QUIET, TOOL, ROOM, FLOATING, UTILITY }
    private static final int BLUE = 0xff1957d4;
    private static final int INK = 0xff1b304b;
    private final Context context;

    Actions(Context context) { this.context = context; }

    int dp(int value) {
        return Math.round(value * context.getResources().getDisplayMetrics().density);
    }

    private Drawable icon(int id, int color) {
        if (id == 0) return null;
        Drawable drawable = context.getDrawable(id).mutate();
        drawable.setTint(color);
        return drawable;
    }

    void showDialog(AlertDialog dialog) {
        dialog.show();
        Rect padding = new Rect();
        Drawable background = dialog.getWindow().getDecorView().getBackground();
        if (background != null) background.getPadding(padding);
        GradientDrawable card = new GradientDrawable();
        card.setColor(Color.WHITE);
        card.setCornerRadius(dp(20));
        dialog.getWindow().setBackgroundDrawable(new InsetDrawable(card, padding.left, padding.top,
                padding.right, padding.bottom));
    }

    Switch toggle(String title) {
        Switch toggle = new Switch(context);
        toggle.setText(title);
        toggle.setSwitchPadding(dp(8));
        toggle.setTextSize(16);
        toggle.setTextColor(INK);
        toggle.setMinHeight(dp(48));
        return toggle;
    }

    Button make(String title, int symbol, Style style, Runnable click) {
        boolean hero = style == Style.PRIMARY || style == Style.SECONDARY;
        boolean tool = style == Style.TOOL || style == Style.FLOATING;
        boolean compact = tool || style == Style.ROOM;
        int foreground = BLUE, background = 0xffe9f0ff;
        switch (style) {
            case PRIMARY: case ROOM: foreground = Color.WHITE; background = BLUE; break;
            case SOURCE: foreground = INK; background = 0xfff2f6fd; break;
            case DANGER: foreground = 0xffbb2334; background = 0xffffeff1; break;
            case QUIET: foreground = 0xff536883; background = Color.TRANSPARENT; break;
            case FLOATING: foreground = Color.WHITE; background = 0xdc182742; break;
            default: break;
        }
        GradientDrawable surface = new GradientDrawable();
        if (style == Style.PRIMARY || style == Style.ROOM) {
            surface.setOrientation(GradientDrawable.Orientation.LEFT_RIGHT);
            surface.setColors(new int[]{0xff2066ea, BLUE});
        } else surface.setColor(background);
        surface.setCornerRadius(dp(compact ? 13 : 15));
        Button button = new Button(context);
        button.setStateListAnimator(null);
        button.setAllCaps(false);
        button.setMinWidth(dp(48));
        button.setMinimumWidth(dp(48));
        button.setMinHeight(dp(hero ? 58 : compact ? 48 : 50));
        button.setTextColor(foreground);
        button.setTextSize(hero ? 18 : compact ? 14 : 16);
        button.setTypeface(Typeface.create("sans-serif-medium", hero ? Typeface.BOLD : Typeface.NORMAL));
        GradientDrawable mask = new GradientDrawable();
        mask.setColor(Color.WHITE);
        mask.setCornerRadius(dp(compact ? 13 : 15));
        RippleDrawable ripple = new RippleDrawable(ColorStateList.valueOf(foreground == Color.WHITE ?
                0x49ffffff : 0x281957d4), surface, mask);
        // Keep the 48dp touch target even with a visible gap between toolbar actions.
        button.setBackground(compact && style != Style.FLOATING ? new InsetDrawable(ripple, dp(3)) : ripple);
        int padding = dp(tool ? 13 : compact ? 12 : 16);
        button.setPaddingRelative(padding, dp(8), padding, dp(8));
        button.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        button.setCompoundDrawablePadding(dp(tool ? 0 : compact ? 6 : 12));
        Drawable left = icon(symbol, style == Style.SOURCE ? BLUE : foreground);
        Drawable right = hero ? icon(R.drawable.ic_forward, foreground)
                : style == Style.SOURCE ? icon(R.drawable.ic_chevron, 0xff7797d6) : null;
        button.setCompoundDrawablesRelativeWithIntrinsicBounds(left, null, right, null);
        if (right != null) {
            // Drop the decorative arrow before wrapping larger text.
            int required = 2 * padding + left.getIntrinsicWidth() + right.getIntrinsicWidth()
                    + 2 * button.getCompoundDrawablePadding() + (int)Math.ceil(button.getPaint().measureText(title));
            button.addOnLayoutChangeListener((v, l, t, r, b, oldL, oldT, oldR, oldB) -> {
                if (r - l == oldR - oldL) return;
                button.post(() -> {
                    Drawable arrow = button.getWidth() >= required ? right : null;
                    if (button.getCompoundDrawablesRelative()[2] != arrow)
                        button.setCompoundDrawablesRelativeWithIntrinsicBounds(left, null, arrow, null);
                });
            });
        }
        if (tool) {
            button.setContentDescription(title);
            button.setTooltipText(title);
        } else button.setText(title);
        button.setOnClickListener(v -> click.run());
        if (!compact) {
            LinearLayout.LayoutParams layout = new LinearLayout.LayoutParams(-1, -2);
            if (!hero) layout.topMargin = dp(10);
            button.setLayoutParams(layout);
        }
        return button;
    }
}
