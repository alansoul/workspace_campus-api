import { IsInt, IsNotEmpty, IsString, MaxLength, Min } from 'class-validator';

export class CreateGigDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  title!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(3000)
  description!: string;

  @IsInt()
  @Min(50)
  budget!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  category!: string;
}

export class CreateProposalDto {
  @IsInt()
  @Min(50)
  bidAmount!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  coverLetter!: string;

  @IsInt()
  @Min(1)
  deliveryDays!: number;
}