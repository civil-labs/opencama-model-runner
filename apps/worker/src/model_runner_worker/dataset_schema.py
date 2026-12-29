"""The files of a civil-os modeling dataset, schema version 1.0.

From civil-os's public README (api/proto/public/README.md, "Files and columns"). The reader and
the synthetic generator both use this table, so they can't disagree about a column.
"""

from dataclasses import dataclass

import pyarrow as pa

SCHEMA_MAJOR = 1
SCHEMA_VERSION = "1.0"

TIMESTAMP = pa.timestamp("us", tz="UTC")
MONEY = pa.decimal128(19, 4)
SHARE = pa.decimal128(9, 4)

_TYPES: dict[str, pa.DataType] = {
    "string": pa.string(),
    "double": pa.float64(),
    "int32": pa.int32(),
    "boolean": pa.bool_(),
    "timestamp": TIMESTAMP,
    "money": MONEY,
    "share": SHARE,
    "modifier": pa.decimal128(5, 4),
    "geometry": pa.binary(),
}


@dataclass(frozen=True)
class File:
    name: str
    schema: pa.Schema
    has_properties: bool = False
    # Left out of a dataset made without a valuation.
    needs_valuation: bool = False


def _file(name: str, columns: str, **kw: bool) -> File:
    """`columns` is README shorthand: "parcel_id string, land_area_sq_m double?"."""
    fields = []
    for column in columns.split(","):
        field, kind = column.split()
        fields.append(pa.field(field, _TYPES[kind.rstrip("?")], nullable=kind.endswith("?")))
    return File(name, pa.schema(fields), **kw)


_VERSION = "valid_from timestamp?, valid_to timestamp?"

FILES: dict[str, File] = {
    f.name: f
    for f in [
        _file(
            "parcels",
            f"parcel_id string, legacy_id string?, {_VERSION}, land_use_id string, "
            "address_id string?, land_area_sq_m double?, frontage_m double?, depth_m double?",
            has_properties=True,
        ),
        _file(
            "parcel_geometry",
            f"parcel_id string, {_VERSION}, geometry geometry, centroid_longitude double?, "
            "centroid_latitude double?, geodesic_area_sq_m double",
        ),
        _file("parcel_neighborhoods", f"parcel_id string, neighborhood_id string, {_VERSION}"),
        _file(
            "improvements",
            f"improvement_id string, legacy_id string?, {_VERSION}, improvement_type_id string, "
            "improvement_condition_id string?, improvement_quality_id string?, "
            "address_id string?, area_sq_m double?, full_bathrooms int32?, "
            "half_bathrooms int32?, bedrooms int32?, year_built int32?, "
            "effective_year_built int32?, units int32?, "
            "depreciation_modifier_override modifier?, "
            "quality_adjustment_modifier_override double?",
            has_properties=True,
        ),
        _file(
            "parcel_improvements",
            f"parcel_id string, improvement_id string, is_primary boolean, {_VERSION}",
        ),
        _file(
            "sales",
            "sale_id string, legacy_id string?, transfer_timestamp timestamp, "
            "transfer_amount money?, deed_book string?, deed_page string?",
        ),
        _file("sale_parcels", "sale_id string, parcel_id string, transferred_share share?"),
        _file(
            "sale_improvements", "sale_id string, improvement_id string, transferred_share share?"
        ),
        _file("sale_codes", "sale_id string, transfer_code_id string"),
        _file(
            "parcel_values",
            "parcel_id string, market_value money, assessed_value money",
            needs_valuation=True,
        ),
        _file(
            "improvement_values",
            "improvement_id string, market_value money, assessed_value money",
            needs_valuation=True,
        ),
        _file(
            "land_uses", "land_use_id string, land_use_type_id string?, code string?, name string"
        ),
        _file("land_use_types", "land_use_type_id string, code string?, name string"),
        _file("improvement_types", "improvement_type_id string, code string?, name string"),
        _file(
            "improvement_conditions",
            "improvement_condition_id string, legacy_id string?, name string, "
            "depreciation_modifier modifier",
        ),
        _file(
            "improvement_qualities",
            "improvement_quality_id string, legacy_id string?, name string, "
            "quality_adjustment_modifier double",
        ),
        _file(
            "neighborhoods",
            "neighborhood_id string, neighborhood_definition_id string, legacy_id string?, "
            "name string",
        ),
        _file(
            "neighborhood_definitions",
            "neighborhood_definition_id string, legacy_id string?, name string",
        ),
        _file(
            "transfer_codes",
            "transfer_code_id string, transfer_code_type_id string?, legacy_id string?, "
            "name string, description string?",
        ),
        _file(
            "transfer_code_types",
            "transfer_code_type_id string, legacy_id string?, name string, description string?",
        ),
        _file(
            "addresses",
            "address_id string, formatted_address string, locality string?, postal_code string?, "
            "administrative_area_code string?, country_code string?, longitude double?, "
            "latitude double?",
        ),
    ]
}
