// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture.providers;

/** Host-JVM double for the string field JNI contract. */
public final class Field {
  private final String key;
  private final String value;

  public Field(String key, String value) {
    this.key = key;
    this.value = value;
  }

  public String getKey() {
    return key;
  }

  public int getValueType() {
    return 1;
  }

  public String getStringValue() {
    return value;
  }

  public byte[] getByteArrayValue() {
    throw new UnsupportedOperationException();
  }
}

// The JNI initializer also looks up both concrete FieldValue classes.
final class FieldValue {
  static final class BinaryField {
    public byte[] getByteArrayValue() {
      throw new UnsupportedOperationException();
    }
  }

  static final class StringField {
    public String getStringValue() {
      throw new UnsupportedOperationException();
    }
  }
}
