// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { tokenizer, TokenType as T } from '@csstools/css-tokenizer';

// Tokenize rather than matching url(...) with a regex. CSS permits escapes,
// comments, nested functions and both quoted and unquoted URLs.
export function sanitizeCss(css: string): string {
  const input = tokenizer({ css });
  let output = '';
  let squareDepth = 0;
  let attributeOperand = false;
  while (!input.endOfFile()) {
    const token = input.nextToken();
    const raw = token[1];
    switch (token[0]) {
      case T.Comment:
        output += raw === '/* rr_split */' ? raw : ' ';
        break;
      case T.BadString:
      case T.BadURL:
        return '';
      case T.String:
        // Includes generated content and arbitrary strings in custom properties.
        output += '""';
        attributeOperand = false;
        break;
      case T.OpenSquare:
        squareDepth++;
        output += raw;
        break;
      case T.CloseSquare:
        squareDepth = Math.max(0, squareDepth - 1);
        attributeOperand = false;
        output += raw;
        break;
      case T.Delim:
        if (squareDepth && raw === '=') attributeOperand = true;
        output += raw;
        break;
      case T.Ident:
        // CSS attribute values can also be bare identifiers, including escapes.
        output += attributeOperand ? '""' : raw;
        attributeOperand = false;
        break;
      case T.URL:
        output += 'none';
        break;
      case T.Function:
        if (/^(url|src|image|(-webkit-)?image-set)$/i.test(token[4].value)) {
          let depth = 1;
          while (depth && !input.endOfFile()) {
            const [type] = input.nextToken();
            if (type === T.Function || type === T.OpenParen) depth++;
            if (type === T.CloseParen) depth--;
          }
          output += 'none';
        } else output += raw;
        break;
      case T.AtKeyword:
        if (/^(import|font-face|namespace)$/i.test(token[4].value)) {
          // Retain the rule index for subsequent CSSOM edits.
          while (!input.endOfFile()) {
            const [type] = input.nextToken();
            if (type === T.Semicolon) break;
            if (type === T.OpenCurly) {
              let depth = 1;
              while (depth && !input.endOfFile()) {
                const [child] = input.nextToken();
                if (child === T.OpenCurly) depth++;
                if (child === T.CloseCurly) depth--;
              }
              break;
            }
          }
          output += '@media not all {}';
        } else output += raw;
        break;
      default:
        output += raw;
    }
  }
  return output;
}
